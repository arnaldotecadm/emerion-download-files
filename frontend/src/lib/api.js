import { S3Client, ListObjectsV2Command, PutObjectCommand, DeleteObjectCommand } from "@aws-sdk/client-s3";
import { fromCognitoIdentityPool } from "@aws-sdk/credential-providers";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";

const REGION = process.env.REACT_APP_AWS_REGION;
const BUCKET = process.env.REACT_APP_S3_BUCKET;
const IDENTITY_POOL_ID = process.env.REACT_APP_COGNITO_IDENTITY_POOL_ID;
const USER_POOL_ID = process.env.REACT_APP_COGNITO_USER_POOL_ID;
const BASE_PREFIX = "";
const PRESIGN_EXPIRY = 900;
const LOGIN_KEY = `cognito-idp.${REGION}.amazonaws.com/${USER_POOL_ID}`;

let _client = null;
let _clientKey = null;

const getS3 = (idToken) => {
  const key = idToken || "guest";
  if (_client && _clientKey === key) return _client;
  _client = new S3Client({
    region: REGION,
    requestChecksumCalculation: "WHEN_REQUIRED",
    responseChecksumValidation: "WHEN_REQUIRED",
    credentials: fromCognitoIdentityPool({
      identityPoolId: IDENTITY_POOL_ID,
      ...(idToken ? { logins: { [LOGIN_KEY]: idToken } } : {}),
      clientConfig: { region: REGION },
    }),
  });
  _clientKey = key;
  return _client;
};

const publicObjectUrl = (key, downloadName) => {
  const encodedKey = key.split("/").map(encodeURIComponent).join("/");
  const url = new URL(`https://${BUCKET}.s3.${REGION}.amazonaws.com/${encodedKey}`);
  if (downloadName) {
    url.searchParams.set("response-content-disposition", `attachment; filename="${downloadName}"`);
  }
  return url.toString();
};

const xmlText = (node, name) =>
  node.getElementsByTagNameNS("*", name)[0]?.textContent || "";

const parseXml = (text) => {
  const document = new DOMParser().parseFromString(text, "application/xml");
  if (document.getElementsByTagName("parsererror").length) {
    throw new Error("S3 returned an invalid XML response");
  }
  return document;
};

const publicListLevel = async (prefix) => {
  const folders = [];
  const objects = [];
  let token;
  do {
    const url = new URL(`https://${BUCKET}.s3.${REGION}.amazonaws.com/`);
    url.searchParams.set("list-type", "2");
    url.searchParams.set("delimiter", "/");
    url.searchParams.set("prefix", prefix);
    if (token) url.searchParams.set("continuation-token", token);

    const response = await fetch(url);
    const body = await response.text();
    const document = parseXml(body);
    if (!response.ok) {
      const code = xmlText(document, "Code");
      const message = xmlText(document, "Message");
      throw new Error(code ? `S3 ${code}: ${message || "request denied"}` : `S3 request failed (${response.status})`);
    }

    Array.from(document.getElementsByTagNameNS("*", "CommonPrefixes"))
      .map((node) => xmlText(node, "Prefix"))
      .filter(Boolean)
      .forEach((folder) => folders.push(folder));
    Array.from(document.getElementsByTagNameNS("*", "Contents")).forEach((node) => {
      const key = xmlText(node, "Key");
      if (key && !key.endsWith("/")) {
        objects.push({
          Key: key,
          Size: Number(xmlText(node, "Size")),
          LastModified: xmlText(node, "LastModified"),
        });
      }
    });

    const truncated = xmlText(document, "IsTruncated") === "true";
    token = truncated ? xmlText(document, "NextContinuationToken") : undefined;
    if (truncated && !token) throw new Error("S3 omitted the continuation token for a paginated listing");
  } while (token);
  return { folders: [...new Set(folders)].sort(), objects };
};

const seg = (prefix, parent) => prefix.slice(parent.length).replace(/\/$/, "");

const versionSortKey = (version) => {
  const match = /^(\d+)\.(\d+)\.(\d+)$/.exec(version);
  return match ? [1, ...match.slice(1).map(Number), version] : [0, version];
};

const compareVersions = (a, b) => {
  const aKey = versionSortKey(a);
  const bKey = versionSortKey(b);
  if (aKey[0] !== bKey[0]) return bKey[0] - aKey[0];
  if (aKey[0] === 1) {
    for (let i = 1; i <= 3; i += 1) {
      if (aKey[i] !== bKey[i]) return bKey[i] - aKey[i];
    }
  }
  return b.localeCompare(a);
};

const toFile = (o) => ({
  key: o.Key,
  name: o.Key.replace(/\/$/, "").split("/").pop(),
  size: o.Size,
  last_modified: o.LastModified ? new Date(o.LastModified).toISOString() : null,
});

const filesFor = async (prefix) => {
  const { objects } = await publicListLevel(prefix);
  return objects.map(toFile).sort((a, b) => a.name.toLowerCase().localeCompare(b.name.toLowerCase()));
};

const buildModule = async (modulePrefix) => {
  const name = seg(modulePrefix, BASE_PREFIX);
  const { folders, objects } = await publicListLevel(modulePrefix);
  const versions = folders.map((f) => seg(f, modulePrefix)).sort(compareVersions);
  let latest = null;
  let files = [];
  if (versions.length) {
    latest = versions[0];
    files = await filesFor(`${modulePrefix}${latest}/`);
  } else {
    files = objects.map(toFile);
  }
  return {
    module: name,
    prefix: modulePrefix,
    latest_version: latest,
    latest_prefix: latest ? `${modulePrefix}${latest}/` : modulePrefix,
    versions,
    files,
    file_count: files.length,
    total_size: files.reduce((s, f) => s + (f.size || 0), 0),
  };
};

export const getStatus = async () => {
  try {
    await publicListLevel(BASE_PREFIX);
    return { connected: true, bucket: BUCKET, region: REGION, base_prefix: BASE_PREFIX };
  } catch (e) {
    return { connected: false, bucket: BUCKET, region: REGION, error: e?.message || "S3 error" };
  }
};

export const getModules = async () => {
  const { folders } = await publicListLevel(BASE_PREFIX);
  return Promise.all(folders.map((mp) => buildModule(mp)));
};

export const getModule = async (module, version) => {
  const modulePrefix = `${BASE_PREFIX}${module}/`;
  const info = await buildModule(modulePrefix);
  if (version && info.versions.includes(version)) {
    const versionPrefix = `${modulePrefix}${version}/`;
    info.files = await filesFor(versionPrefix);
    info.file_count = info.files.length;
    info.total_size = info.files.reduce((s, f) => s + (f.size || 0), 0);
  }
  return info;
};

export const getDownloadUrl = async (key) => {
  const name = key.replace(/\/$/, "").split("/").pop();
  return { key, name, url: publicObjectUrl(key, name) };
};

export const uploadFiles = async (module, version, files, idToken) => {
  const s3 = getS3(idToken);
  const uploaded = [];
  for (const f of files) {
    const safe = f.name.replace(/[/\\]/g, "_");
    const key = `${BASE_PREFIX}${module}/${version}/${safe}`;
    const body = new Uint8Array(await f.arrayBuffer());
    await s3.send(
      new PutObjectCommand({
        Bucket: BUCKET,
        Key: key,
        Body: body,
        ContentType: f.type || "application/octet-stream",
      })
    );
    uploaded.push(key);
  }
  return { uploaded, count: uploaded.length, module, version };
};

export const getUploadUrl = async (module, version, filename, idToken) => {
  const s3 = getS3(idToken);
  const safe = filename.replace(/[/\\]/g, "_");
  const key = `${BASE_PREFIX}${module}/${version}/${safe}`;
  const url = await getSignedUrl(s3, new PutObjectCommand({ Bucket: BUCKET, Key: key }), {
    expiresIn: PRESIGN_EXPIRY,
  });
  return { url, key };
};

// Raw XHR PUT so we get real upload progress events in the browser.
export const uploadWithProgress = (url, file, onProgress) =>
  new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open("PUT", url);
    xhr.upload.onprogress = (e) => {
      if (e.lengthComputable) onProgress(Math.round((e.loaded / e.total) * 100));
    };
    xhr.onload = () =>
      xhr.status >= 200 && xhr.status < 300
        ? resolve()
        : reject(new Error(`HTTP ${xhr.status}`));
    xhr.onerror = () => reject(new Error("Network error"));
    xhr.send(file);
  });

export const getFileText = async (key) => {
  const response = await fetch(publicObjectUrl(key));
  if (!response.ok) throw new Error(`S3 GetObject failed (${response.status})`);
  return response.text();
};

export const listVersionFiles = (module, version) =>
  filesFor(`${BASE_PREFIX}${module}/${version}/`);

export const deleteKey = async (key, idToken) => {
  await getS3(idToken).send(new DeleteObjectCommand({ Bucket: BUCKET, Key: key }));
  return { key };
};

export const deleteVersion = async (module, version, idToken) => {
  const s3 = getS3(idToken);
  const prefix = `${BASE_PREFIX}${module}/${version}/`;
  let token;
  const keys = [];
  do {
    const r = await s3.send(new ListObjectsV2Command({ Bucket: BUCKET, Prefix: prefix, ContinuationToken: token }));
    (r.Contents || []).forEach((o) => keys.push(o.Key));
    token = r.IsTruncated ? r.NextContinuationToken : undefined;
  } while (token);
  for (const k of keys) await s3.send(new DeleteObjectCommand({ Bucket: BUCKET, Key: k }));
  return { count: keys.length };
};

export const formatBytes = (bytes) => {
  if (!bytes || bytes <= 0) return "0 B";
  const units = ["B", "KB", "MB", "GB", "TB"];
  const i = Math.floor(Math.log(bytes) / Math.log(1024));
  return `${(bytes / Math.pow(1024, i)).toFixed(i === 0 ? 0 : 1)} ${units[i]}`;
};

export const fileCategory = (name) => {
  const ext = name.split(".").pop().toLowerCase();
  if (["exe", "bin", "dll", "app", "msi", "deb", "rpm", "jar"].includes(ext)) return "binaries";
  if (["zip", "tar", "gz", "rar", "7z", "tgz"].includes(ext)) return "archives";
  if (["json", "yaml", "yml", "xml", "conf", "ini", "env", "toml"].includes(ext)) return "configs";
  if (["sha256", "md5", "sig", "asc", "sum"].includes(ext)) return "checksums";
  return "docs";
};
