const MAX_VERSION_RESOURCE_SIZE = 1024 * 1024;
const MAX_RESOURCE_DEPTH = 8;

const readView = async (file, offset, length) => {
  if (
    !Number.isSafeInteger(offset) ||
    !Number.isSafeInteger(length) ||
    offset < 0 ||
    length < 0 ||
    offset + length > file.size
  ) {
    return null;
  }
  const buffer = await file.slice(offset, offset + length).arrayBuffer();
  return buffer.byteLength === length ? new DataView(buffer) : null;
};

const hasRange = (view, offset, length) =>
  offset >= 0 && length >= 0 && offset + length <= view.byteLength;

const readDirectory = async (file, resourceOffset, resourceSize, offset) => {
  const header = await readView(file, resourceOffset + offset, 16);
  if (!header || !hasRange(header, 0, 16)) return null;

  const count = header.getUint16(12, true) + header.getUint16(14, true);
  const entriesOffset = offset + 16;
  const entriesSize = count * 8;
  if (count > 4096 || entriesOffset + entriesSize > resourceSize) return null;

  const entries = await readView(file, resourceOffset + entriesOffset, entriesSize);
  if (!entries) return null;

  return Array.from({ length: count }, (_, index) => {
    const entryOffset = index * 8;
    return {
      id: entries.getUint32(entryOffset, true),
      target: entries.getUint32(entryOffset + 4, true),
    };
  });
};

const getVersionFromResource = (view) => {
  if (!hasRange(view, 0, 6)) return null;
  const length = view.getUint16(0, true);
  const valueLength = view.getUint16(2, true);
  if (length < 6 || length > view.byteLength || valueLength < 52) return null;

  let cursor = 6;
  const key = [];
  while (cursor + 1 < length) {
    const character = view.getUint16(cursor, true);
    cursor += 2;
    if (character === 0) break;
    key.push(String.fromCharCode(character));
  }
  if (key.join("") !== "VS_VERSION_INFO") return null;

  cursor = (cursor + 3) & ~3;
  if (!hasRange(view, cursor, 52)) return null;
  if (view.getUint32(cursor, true) !== 0xfeef04bd) return null;

  const fileVersionMs = view.getUint32(cursor + 8, true);
  const fileVersionLs = view.getUint32(cursor + 12, true);
  return [
    fileVersionMs >>> 16,
    fileVersionMs & 0xffff,
    fileVersionLs >>> 16,
    fileVersionLs & 0xffff,
  ].join(".");
};

export const getExecutableFileVersion = async (file) => {
  const dosHeader = await readView(file, 0, 64);
  if (!dosHeader || dosHeader.getUint16(0, true) !== 0x5a4d) return null;

  const peOffset = dosHeader.getUint32(0x3c, true);
  const peHeader = await readView(file, peOffset, 24);
  if (!peHeader || peHeader.getUint32(0, true) !== 0x00004550) return null;

  const sectionCount = peHeader.getUint16(6, true);
  const optionalHeaderSize = peHeader.getUint16(20, true);
  if (sectionCount === 0 || sectionCount > 96) return null;

  const optionalHeaderOffset = peOffset + 24;
  const headerSize = optionalHeaderSize + sectionCount * 40;
  const headers = await readView(file, optionalHeaderOffset, headerSize);
  if (!headers) return null;

  const magic = headers.getUint16(0, true);
  const directoryOffset = magic === 0x10b ? 96 : magic === 0x20b ? 112 : null;
  const directoryCountOffset = magic === 0x10b ? 92 : 108;
  if (
    directoryOffset === null ||
    optionalHeaderSize < directoryOffset + 24 ||
    headers.getUint32(directoryCountOffset, true) < 3
  ) {
    return null;
  }

  const resourceRva = headers.getUint32(directoryOffset + 16, true);
  const resourceSize = headers.getUint32(directoryOffset + 20, true);
  if (!resourceRva || resourceSize < 16) return null;

  const sectionsOffset = optionalHeaderSize;
  let resourceOffset = null;
  let resourceSectionSize = 0;
  for (let index = 0; index < sectionCount; index += 1) {
    const offset = sectionsOffset + index * 40;
    const virtualSize = headers.getUint32(offset + 8, true);
    const virtualAddress = headers.getUint32(offset + 12, true);
    const rawSize = headers.getUint32(offset + 16, true);
    const rawOffset = headers.getUint32(offset + 20, true);
    const delta = resourceRva - virtualAddress;
    if (delta >= 0 && delta < Math.max(virtualSize, rawSize) && delta < rawSize) {
      resourceOffset = rawOffset + delta;
      resourceSectionSize = rawSize - delta;
      break;
    }
  }
  if (resourceOffset === null) return null;

  const boundedResourceSize = Math.min(resourceSize, resourceSectionSize);
  const visited = new Set();

  const findVersion = async (directoryOffset, depth) => {
    if (depth > MAX_RESOURCE_DEPTH || visited.has(directoryOffset)) return null;
    visited.add(directoryOffset);

    const entries = await readDirectory(
      file,
      resourceOffset,
      boundedResourceSize,
      directoryOffset,
    );
    if (!entries) return null;

    for (const entry of entries) {
      const targetOffset = entry.target & 0x7fffffff;
      if (entry.target & 0x80000000) {
        const version = await findVersion(targetOffset, depth + 1);
        if (version) return version;
        continue;
      }

      if (targetOffset + 16 > boundedResourceSize) continue;
      const dataEntry = await readView(file, resourceOffset + targetOffset, 16);
      if (!dataEntry) continue;
      const dataRva = dataEntry.getUint32(0, true);
      const dataSize = dataEntry.getUint32(4, true);
      if (!dataSize || dataSize > MAX_VERSION_RESOURCE_SIZE) continue;

      let dataOffset = null;
      for (let index = 0; index < sectionCount; index += 1) {
        const sectionOffset = sectionsOffset + index * 40;
        const virtualSize = headers.getUint32(sectionOffset + 8, true);
        const virtualAddress = headers.getUint32(sectionOffset + 12, true);
        const rawSize = headers.getUint32(sectionOffset + 16, true);
        const rawOffset = headers.getUint32(sectionOffset + 20, true);
        const delta = dataRva - virtualAddress;
        if (
          delta >= 0 &&
          delta < Math.max(virtualSize, rawSize) &&
          delta + dataSize <= rawSize
        ) {
          dataOffset = rawOffset + delta;
          break;
        }
      }
      if (dataOffset === null) continue;

      const resource = await readView(file, dataOffset, dataSize);
      const version = resource && getVersionFromResource(resource);
      if (version) return version;
    }
    return null;
  };

  const typeEntries = await readDirectory(
    file,
    resourceOffset,
    boundedResourceSize,
    0,
  );
  const versionType = typeEntries?.find(
    (entry) => (entry.id & 0x80000000) === 0 && entry.id === 16,
  );
  if (!versionType || !(versionType.target & 0x80000000)) return null;

  return findVersion(versionType.target & 0x7fffffff, 1);
};
