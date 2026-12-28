import { S3Client, ListObjectsV2Command, PutObjectCommand, GetObjectCommand, DeleteObjectCommand } from "@aws-sdk/client-s3";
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

const HUB_URL = (process.env.REACT_APP_VERTICEHUB_URL || "").replace(/\/$/, "");

const hubGet = async (path, idToken) => {
  let response;
  try {
    response = await fetch(`${HUB_URL}/api/v1${path}`, {
      headers: idToken ? { Authorization: `Bearer ${idToken}` } : {},
    });
  } catch {
    throw new Error("Unable to reach VerticeHub");
  }
  if (!response.ok) {
    let message;
    try {
      message = (await response.json())?.message;
    } catch {
      // non-JSON error body
    }
    throw new Error(message || `VerticeHub request failed (${response.status})`);
  }
  return response.json();
};

const toFile = (module, version, f) => ({
  key: `${BASE_PREFIX}${module}/${version}/${f.name}`,
  name: f.name,
  size: f.size,
  last_modified: f.lastModified ? new Date(f.lastModified).toISOString() : null,
});

const sortFiles = (files) =>
  files.sort((a, b) => a.name.toLowerCase().localeCompare(b.name.toLowerCase()));

const buildModule = (mod, latest) => {
  const versions = mod.versions.map((v) => v.name).sort(compareVersions);
  const latestVersion = latest?.version || versions[0] || null;
  const latestFiles = latest?.files || mod.versions.find((v) => v.name === latestVersion)?.files || [];
  const files = sortFiles(latestFiles.map((f) => toFile(mod.name, latestVersion, f)));
  return {
    module: mod.name,
    prefix: `${BASE_PREFIX}${mod.name}/`,
    latest_version: latestVersion,
    latest_prefix: latestVersion ? `${BASE_PREFIX}${mod.name}/${latestVersion}/` : `${BASE_PREFIX}${mod.name}/`,
    versions,
    files,
    file_count: files.length,
    total_size: files.reduce((s, f) => s + (f.size || 0), 0),
  };
};

let _tree = null;

export const getModules = async (idToken) => {
  const [tree, latest] = await Promise.all([
    hubGet("/files/tree", idToken),
    hubGet("/files/latest-versions", idToken),
  ]);
  _tree = tree;
  const latestByModule = new Map(latest.map((l) => [l.module, l]));
  return (tree.modules || []).map((m) => buildModule(m, latestByModule.get(m.name)));
};

export const getStatus = async (idToken) => {
  try {
    await hubGet("/files/latest-versions", idToken);
    return { connected: true, source: HUB_URL };
  } catch (e) {
    return { connected: false, source: HUB_URL, error: e?.message || "VerticeHub error" };
  }
};

export const listVersionFiles = async (module, version, idToken) => {
  const tree = await hubGet("/files/tree", idToken);
  _tree = tree;
  const v = tree.modules?.find((m) => m.name === module)?.versions.find((x) => x.name === version);
  return sortFiles((v?.files || []).map((f) => toFile(module, version, f)));
};

export const getModule = async (module, version, idToken) => {
  const tree = _tree || (await hubGet("/files/tree", idToken));
  const mod = tree.modules?.find((m) => m.name === module);
  if (!mod) throw new Error(`Module ${module} not found`);
  const info = buildModule(mod, null);
  const v = mod.versions.find((x) => x.name === version);
  if (v) {
    info.files = sortFiles(v.files.map((f) => toFile(module, version, f)));
    info.file_count = info.files.length;
    info.total_size = info.files.reduce((s, f) => s + (f.size || 0), 0);
  }
  return info;
};
// Downloads a whole module version as a ZIP through VerticeHub (the S3 bucket stays private).
export const downloadVersionZip = async (module, version, idToken) => {
  let response;
  try {
    response = await fetch(
      `${HUB_URL}/api/v1/files/${encodeURIComponent(module)}/${encodeURIComponent(version)}/download`,
      { headers: idToken ? { Authorization: `Bearer ${idToken}` } : {} },
    );
  } catch {
    throw new Error("Unable to reach VerticeHub");
  }
  if (!response.ok) {
    let message;
    try {
      message = (await response.json())?.message;
    } catch {
      // non-JSON error body
    }
    throw new Error(message || `Download failed (${response.status})`);
  }
  const blob = await response.blob();
  const match = /filename="?([^";]+)"?/.exec(response.headers.get("Content-Disposition") || "");
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = match?.[1] || `${module}-${version}.zip`;
  a.style.display = "none";
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  setTimeout(() => URL.revokeObjectURL(url), 10000);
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

export const getDownloadUrl = async (key, idToken) => {
  const filename = key.split("/").pop();
  const s3 = getS3(idToken);
  const url = await getSignedUrl(
    s3,
    new GetObjectCommand({
      Bucket: BUCKET,
      Key: key,
      ResponseContentDisposition: `attachment; filename="${filename}"`,
    }),
    { expiresIn: PRESIGN_EXPIRY },
  );
  return { key, name: filename, url, expires_in: PRESIGN_EXPIRY };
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



const hubErrorMessage = (xhr) => {
  try {
    const body = JSON.parse(xhr.responseText);
    if (body?.message) return body.message;
  } catch {
    // body is not JSON; fall through to the generic message
  }
  if (xhr.status === 413) return "File is too large";
  return `Upload failed (HTTP ${xhr.status})`;
};

// Sends one .exe to VerticeHub (POST /api/v1/files/{module}/upload) with real upload progress.
export const uploadFileToHub = (module, file, version, idToken, onProgress) =>
  new Promise((resolve, reject) => {
    const form = new FormData();
    form.append("file", file);
    if (version) form.append("version", version);
    const xhr = new XMLHttpRequest();
    xhr.open("POST", `${HUB_URL}/api/v1/files/${encodeURIComponent(module)}/upload`);
    if (idToken) xhr.setRequestHeader("Authorization", `Bearer ${idToken}`);
    xhr.upload.onprogress = (e) => {
      if (e.lengthComputable) onProgress?.(Math.round((e.loaded / e.total) * 100));
    };
    xhr.onload = () => {
      if (xhr.status >= 200 && xhr.status < 300) {
        try {
          resolve(JSON.parse(xhr.responseText));
        } catch {
          resolve({});
        }
      } else {
        reject(new Error(hubErrorMessage(xhr)));
      }
    };
    xhr.onerror = () => reject(new Error("Network error"));
    xhr.send(form);
  });

export const getFileText = async (key, idToken) => {
  const link = await getDownloadUrl(key, idToken);
  const response = await fetch(link.url);
  if (!response.ok) throw new Error(`S3 GetObject failed (${response.status})`);
  return response.text();
};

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





