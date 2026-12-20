/**
 * Gallery 后台使用的 GitHub API / Git Data API 纯函数（浏览器与 Node 测试共用）。
 * 只依赖 fetch / btoa / atob / TextEncoder 等标准 API，不直接操作 DOM。
 */

export const GITHUB_API = 'https://api.github.com';

export const IMAGE_EXTENSIONS = ['.jpg', '.jpeg', '.png', '.gif', '.bmp', '.webp', '.tiff', '.svg'];
export const VIDEO_EXTENSIONS = ['.mp4', '.avi', '.mov', '.wmv', '.flv', '.webm', '.mkv', '.m4v'];

const IMAGE_SET = new Set(IMAGE_EXTENSIONS);
const VIDEO_SET = new Set(VIDEO_EXTENSIONS);

// 与 build_gallery.py 的媒体支持保持一致；这里只做前端配额，真正的仓库权限由 GitHub token 控制。
export const MAX_IMAGE_BYTES = 50 * 1024 * 1024;
export const MAX_VIDEO_BYTES = 95 * 1024 * 1024;
export const MAX_BATCH_FILES = 20;
export const MAX_BATCH_BYTES = 200 * 1024 * 1024;
export const MAX_PAGE_FILES = 150; // 一次后台操作建议的批量删除上限
export const MAX_RENAME_FILES = 1000; // 重命名相册时一次最多移动的文件数（只改树引用，不重新上传内容）
// 仓库顶层保留目录：是程序/主题/资源，不属于相册，也不能作为新相册名或被内容管理误识别。
export const RESERVED_ALBUM_NAMES = Object.freeze(['assets', 'themes', 'admin', 'tests', 'docs', 'cloudflare-worker']);
const RESERVED_ALBUM_SET = new Set(RESERVED_ALBUM_NAMES);

export class GitHubApiError extends Error {
  constructor(message, { status = 0, method = '', path = '', details = null } = {}) {
    super(message);
    this.name = 'GitHubApiError';
    this.status = status;
    this.method = method;
    this.path = path;
    this.details = details;
  }
}

function defaultFetch() {
  if (typeof globalThis.fetch !== 'function') throw new GitHubApiError('当前环境不支持 fetch');
  return globalThis.fetch.bind(globalThis);
}

export function extensionOf(filename) {
  const base = String(filename).toLowerCase();
  const index = base.lastIndexOf('.');
  return index > 0 ? base.slice(index) : '';
}

export function mediaKind(filename) {
  const ext = extensionOf(filename);
  if (IMAGE_SET.has(ext)) return 'image';
  if (VIDEO_SET.has(ext)) return 'video';
  return null;
}

/** 单个文件的前端大小限制（GitHub 单文件硬上限 100MB，视频留出 JSON/base64 余量）。 */
export function validateFileSize(filename, size) {
  const kind = mediaKind(filename);
  if (!kind) return `不支持的媒体格式：${filename}`;
  if (!Number.isFinite(size) || size <= 0) return `文件为空或大小无效：${filename}`;
  const limit = kind === 'image' ? MAX_IMAGE_BYTES : MAX_VIDEO_BYTES;
  if (size > limit) {
    return `${filename} 超过 ${kind === 'image' ? '图片 50MB' : '视频 95MB'} 限制（当前 ${formatBytes(size)}）`;
  }
  return null;
}

export function formatBytes(bytes) {
  if (!Number.isFinite(bytes)) return '-';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / 1024 / 1024).toFixed(2)} MB`;
  return `${(bytes / 1024 / 1024 / 1024).toFixed(2)} GB`;
}

/**
 * 清理新相册名。它是 albums 分支的顶层目录名：
 * 不允许路径分隔符、控制字符、隐藏目录或 . / ..，防止写到仓库其它路径。
 */
export function sanitizeAlbumName(input) {
  let name = String(input ?? '').normalize('NFC').trim();
  if (!name) throw new Error('相册名不能为空');
  name = name.replace(/[\\/:*?"<>|\u0000-\u001f\u007f]/g, '_').replace(/\s+/g, ' ').trim();
  if (!name || name === '.' || name === '..' || name.startsWith('.')) {
    throw new Error('相册名不能以 . 开头，也不能是 . 或 ..');
  }
  if (name === 'config.json' || name.startsWith('_') || RESERVED_ALBUM_SET.has(name.toLowerCase())) {
    throw new Error('相册名不能使用保留名称');
  }
  if (Array.from(name).length > 80) throw new Error('相册名不能超过 80 个字符');
  return name;
}

/** 清理上传文件名：去掉任何目录部分，替换文件系统/URL 敏感字符，保留扩展名。 */
export function sanitizeFileName(input) {
  let raw = String(input ?? '').normalize('NFC');
  raw = raw.split(/[\\/]/).pop() || '';
  raw = raw.replace(/[\u0000-\u001f\u007f:*?"<>|]/g, '_').replace(/\s+/g, ' ').trim();
  raw = raw.replace(/^\.+/, '').trim();
  if (!raw) throw new Error('文件名不能为空');
  const kind = mediaKind(raw);
  if (!kind) throw new Error(`不支持的文件格式：${raw}`);
  let ext = '';
  const dot = raw.lastIndexOf('.');
  if (dot > 0) {
    ext = raw.slice(dot);
    raw = raw.slice(0, dot);
  }
  let chars = Array.from(raw);
  if (chars.length > 160) {
    raw = chars.slice(0, 160).join('').trim();
    chars = Array.from(raw);
  }
  if (!raw || raw === '.' || raw === '..') throw new Error('清理后的文件名为空');
  return raw + ext.toLowerCase();
}

/**
 * 不覆盖已有文件：同名时自动追加 -2、-3……
 * existingPaths 可以是完整路径集合；album 给出时只比较该相册内的文件名。
 */
export function uniqueMediaPath(album, filename, existingPaths) {
  const lower = new Set(Array.from(existingPaths, (p) => String(p).toLowerCase()));
  const dot = filename.lastIndexOf('.');
  const stem = dot > 0 ? filename.slice(0, dot) : filename;
  const ext = dot > 0 ? filename.slice(dot) : '';
  for (let i = 1; i < 10000; i++) {
    const candidate = i === 1 ? `${stem}${ext}` : `${stem}-${i}${ext}`;
    const path = `${album}/${candidate}`;
    if (!lower.has(path.toLowerCase())) return { path, name: candidate };
  }
  throw new Error(`无法为 ${filename} 生成不重复的文件名`);
}

/**
 * 规划单个媒体文件的重命名（纯函数，不修改任何内容）。
 * 只能修改文件名主体，扩展名必须保持不变，且不能覆盖同相册已有文件。
 */
export function planMediaRename(album, oldName, input, existingPaths = []) {
  const oldKind = mediaKind(oldName);
  if (!oldKind) throw new Error(`不支持的媒体文件：${oldName}`);
  const raw = String(input ?? '').trim();
  if (raw.includes('/') || raw.includes('\\')) throw new Error('新文件名不能包含路径分隔符');
  let newName;
  try { newName = sanitizeFileName(raw); }
  catch (error) {
    if (!extensionOf(raw)) throw new Error(`重命名需保留原扩展名 ${extensionOf(oldName)}`);
    throw error;
  }
  if (extensionOf(newName) !== extensionOf(oldName)) throw new Error(`重命名只能修改文件名，扩展名需保持 ${extensionOf(oldName)}`);
  const from = `${album}/${oldName}`;
  const to = `${album}/${newName}`;
  if (to === from) throw new Error('新文件名与原文件名相同');
  const lower = to.toLowerCase();
  for (const path of existingPaths) {
    if (path !== from && String(path).toLowerCase() === lower) throw new Error(`相册中已存在同名文件：${newName}`);
  }
  return { from, to, newName, album };
}

/**
 * 规划整个相册重命名：沿用所有已有 blob SHA，把旧相册目录下全部文件移动到新目录。
 * entries 为 GitHub git/trees?recursive=1 返回的文件树；目标名称不得与任何顶层文件/目录冲突。
 */
export function planAlbumRename(currentName, input, entries = []) {
  const raw = String(input ?? '').trim();
  if (raw.includes('/') || raw.includes('\\')) throw new Error('新相册名不能包含路径分隔符');
  const newName = sanitizeAlbumName(raw);
  if (newName === currentName) throw new Error('新相册名与原相册名相同');
  const lower = newName.toLowerCase();
  const taken = (entries || []).some((entry) => {
    const path = String(entry?.path || '');
    const top = path.split('/')[0];
    return top && top.toLowerCase() === lower && top !== currentName;
  });
  if (taken) throw new Error(`目标相册名已存在或被保留：${newName}`);
  const prefix = `${currentName}/`;
  const renames = [];
  for (const entry of entries || []) {
    if (entry?.type !== 'blob' || typeof entry.path !== 'string' || !entry.path.startsWith(prefix) || typeof entry.sha !== 'string') continue;
    renames.push({ from: entry.path, to: `${newName}/${entry.path.slice(prefix.length)}`, sha: entry.sha });
  }
  if (!renames.length) throw new Error(`相册 ${currentName} 中没有可重命名的文件`);
  if (renames.length > MAX_RENAME_FILES) throw new Error(`单个相册文件数超过 ${MAX_RENAME_FILES}，暂不支持整体重命名`);
  return { from: currentName, to: newName, newName, renames };
}

export function bytesToBase64(bytes) {
  const arr = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  if (typeof Buffer !== 'undefined') return Buffer.from(arr).toString('base64');
  let binary = '';
  const chunk = 0x8000;
  for (let i = 0; i < arr.length; i += chunk) {
    binary += String.fromCharCode.apply(null, arr.subarray(i, i + chunk));
  }
  return btoa(binary);
}

export function base64ToBytes(text) {
  const clean = String(text).replace(/\s+/g, '');
  if (typeof Buffer !== 'undefined') return new Uint8Array(Buffer.from(clean, 'base64'));
  const binary = atob(clean);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

export function encodeBase64Utf8(text) {
  return bytesToBase64(new TextEncoder().encode(String(text)));
}

export function decodeBase64Utf8(text) {
  return new TextDecoder().decode(base64ToBytes(text));
}

function encodeRefPath(branch) {
  return String(branch).split('/').map(encodeURIComponent).join('/');
}

export async function githubRequest(token, method, path, { body, fetchImpl, signal } = {}) {
  const doFetch = fetchImpl || defaultFetch();
  const headers = {
    Accept: 'application/vnd.github+json',
    'X-GitHub-Api-Version': '2022-11-28',
    Authorization: `Bearer ${token}`,
  };
  if (body !== undefined) headers['Content-Type'] = 'application/json';

  let response;
  try {
    response = await doFetch(`${GITHUB_API}${path}`, {
      method,
      headers,
      body: body !== undefined ? JSON.stringify(body) : undefined,
      signal,
    });
  } catch (error) {
    if (error && error.name === 'AbortError') {
      throw new GitHubApiError('请求 GitHub 超时，请检查网络后重试', { status: 0, method, path });
    }
    throw new GitHubApiError('无法连接 GitHub，请检查网络后重试', { status: 0, method, path });
  }

  const text = await response.text();
  let data = null;
  if (text) {
    try { data = JSON.parse(text); } catch { data = text; }
  }

  if (!response.ok) {
    const detail = data && typeof data === 'object' && typeof data.message === 'string' ? data.message : `HTTP ${response.status}`;
    let message = detail;
    if (response.status === 401) message = 'GitHub 登录已过期或令牌无效，请退出后重新登录';
    else if (response.status === 403) message = `GitHub 拒绝访问（权限不足或触发限流）：${detail}`;
    else if (response.status === 404) message = `GitHub 资源不存在或令牌无权访问：${detail}`;
    else if (response.status === 422) message = `GitHub 校验失败：${detail}`;
    throw new GitHubApiError(message, { status: response.status, method, path, details: data });
  }
  return data;
}

export async function fetchGitHubUser(token, { fetchImpl } = {}) {
  const data = await githubRequest(token, 'GET', '/user', { fetchImpl });
  if (!data || typeof data.login !== 'string') throw new GitHubApiError('GitHub 返回的用户信息无效');
  return { login: data.login, name: data.name || data.login, avatar_url: data.avatar_url || '' };
}

export async function getBranchHead(token, owner, repo, branch, opts = {}) {
  const ref = await githubRequest(token, 'GET', `/repos/${owner}/${repo}/git/ref/heads/${encodeRefPath(branch)}`, opts);
  if (!ref || !ref.object || typeof ref.object.sha !== 'string') throw new GitHubApiError('无法读取分支头');
  return ref.object.sha;
}

export async function getCommitTreeSha(token, owner, repo, commitSha, opts = {}) {
  const commit = await githubRequest(token, 'GET', `/repos/${owner}/${repo}/git/commits/${commitSha}`, opts);
  if (!commit || !commit.tree || typeof commit.tree.sha !== 'string') throw new GitHubApiError('无法读取提交树');
  return commit.tree.sha;
}

export async function getBranchSnapshot(token, owner, repo, branch, opts = {}) {
  const headSha = await getBranchHead(token, owner, repo, branch, opts);
  const treeSha = await getCommitTreeSha(token, owner, repo, headSha, opts);
  const result = await githubRequest(token, 'GET', `/repos/${owner}/${repo}/git/trees/${treeSha}?recursive=1`, opts);
  if (!result || !Array.isArray(result.tree)) throw new GitHubApiError('无法读取内容分支文件树');
  if (result.truncated) throw new GitHubApiError('内容分支文件树过大，GitHub 返回了截断结果');
  return { headSha, treeSha, entries: result.tree };
}

export async function readRepositoryFile(token, owner, repo, path, ref, opts = {}) {
  const encodedPath = String(path).split('/').map(encodeURIComponent).join('/');
  const data = await githubRequest(token, 'GET', `/repos/${owner}/${repo}/contents/${encodedPath}?ref=${encodeURIComponent(ref)}`, opts);
  if (!data || data.type !== 'file' || data.encoding !== 'base64' || typeof data.content !== 'string') {
    throw new GitHubApiError(`无法读取 ${path}`);
  }
  return decodeBase64Utf8(data.content);
}

/**
 * 将 Git 文件树解析成画廊相册模型。只统计相册目录下直接的受支持媒体文件，忽略隐藏目录/子目录。
 */
export function listAlbumsFromTree(entries) {
  const albums = new Map();
  for (const entry of entries || []) {
    if (!entry || entry.type !== 'blob' || typeof entry.path !== 'string') continue;
    const parts = entry.path.split('/');
    if (parts.length !== 2) continue;
    const [album, filename] = parts;
    if (!album || album.startsWith('.') || album.startsWith('_') || RESERVED_ALBUM_SET.has(album.toLowerCase())) continue;
    const kind = mediaKind(filename);
    if (!kind) continue;
    if (!albums.has(album)) albums.set(album, []);
    albums.get(album).push({ path: entry.path, name: filename, kind, size: entry.size || 0, sha: entry.sha || '' });
  }
  return Array.from(albums, ([name, files]) => {
    files.sort((a, b) => a.name.localeCompare(b.name, 'zh-CN', { numeric: true, sensitivity: 'base' }));
    return { name, files, count: files.length };
  }).sort((a, b) => a.name.localeCompare(b.name, 'zh-CN', { numeric: true, sensitivity: 'base' }));
}

export function parseGalleryConfig(text) {
  let value;
  try { value = JSON.parse(text); } catch (error) { throw new Error(`config.json 不是合法 JSON：${error.message}`); }
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('config.json 顶层必须是对象');
  return value;
}

/**
 * 通过 Git Data API 一次提交多个新增、删除、重命名文件（视频等大文件也支持），不覆盖并发提交。
 * files: [{ path, base64 }]; deletions: [path]; renames: [{ from, to, sha }]（已有 blob 的 SHA）。
 */
export async function publishCommit({
  token, owner, repo, branch, message, files = [], deletions = [], renames = [], fetchImpl, onProgress = () => {},
}) {
  const opts = { fetchImpl };
  if (!files.length && !deletions.length && !renames.length) throw new Error('没有需要发布的内容');
  if (files.length > MAX_BATCH_FILES + 1) throw new Error(`单次最多发布 ${MAX_BATCH_FILES} 个媒体文件`);
  if (renames.length > MAX_RENAME_FILES) throw new Error(`单次最多重命名 ${MAX_RENAME_FILES} 个文件`);
  for (const rename of renames) {
    if (!rename || typeof rename.from !== 'string' || !rename.from || typeof rename.to !== 'string' || !rename.to || rename.from === rename.to || typeof rename.sha !== 'string' || !rename.sha) {
      throw new Error('重命名信息无效');
    }
  }

  for (let attempt = 1; attempt <= 4; attempt++) {
    const snapshot = await getBranchSnapshot(token, owner, repo, branch, opts);
    const entries = [];
    for (let i = 0; i < files.length; i++) {
      const file = files[i];
      onProgress({ stage: 'blob', index: i + 1, total: files.length, text: `上传文件内容 ${i + 1}/${files.length}：${file.path}` });
      const blob = await githubRequest(token, 'POST', `/repos/${owner}/${repo}/git/blobs`, {
        ...opts, body: { content: file.base64, encoding: 'base64' },
      });
      if (!blob || typeof blob.sha !== 'string') throw new GitHubApiError(`上传 ${file.path} 失败`);
      entries.push({ path: file.path, mode: '100644', type: 'blob', sha: blob.sha });
    }
    for (const path of deletions) entries.push({ path, mode: '100644', type: 'blob', sha: null });
    for (const rename of renames) {
      // Git 树同一提交内：新路径引用原 blob SHA（不下载/不上传大文件），旧路径置 null 删除
      entries.push({ path: rename.to, mode: '100644', type: 'blob', sha: rename.sha });
      entries.push({ path: rename.from, mode: '100644', type: 'blob', sha: null });
    }

    onProgress({ stage: 'tree', text: '生成新的目录树与提交…' });
    const tree = await githubRequest(token, 'POST', `/repos/${owner}/${repo}/git/trees`, {
      ...opts, body: { base_tree: snapshot.treeSha, tree: entries },
    });
    if (!tree || typeof tree.sha !== 'string') throw new GitHubApiError('创建目录树失败');
    const commit = await githubRequest(token, 'POST', `/repos/${owner}/${repo}/git/commits`, {
      ...opts, body: { message, tree: tree.sha, parents: [snapshot.headSha] },
    });
    if (!commit || typeof commit.sha !== 'string') throw new GitHubApiError('创建提交失败');

    onProgress({ stage: 'ref', text: '更新相册分支…' });
    try {
      await githubRequest(token, 'PATCH', `/repos/${owner}/${repo}/git/refs/heads/${encodeRefPath(branch)}`, {
        ...opts, body: { sha: commit.sha, force: false },
      });
      onProgress({ stage: 'done', text: '已提交到 GitHub', commitSha: commit.sha });
      return { commitSha: commit.sha, treeSha: tree.sha };
    } catch (error) {
      const conflict = error instanceof GitHubApiError && (error.status === 409 || error.status === 422) && attempt < 4;
      if (!conflict) throw error;
      onProgress({ stage: 'retry', text: '相册分支刚有新提交，正在基于最新内容重试…' });
      await new Promise((resolve) => setTimeout(resolve, 700 * attempt));
    }
  }
  throw new GitHubApiError('发布冲突重试次数已用尽，请刷新后重试');
}

/** 查询某次提交触发的 albums 推送工作流状态；尚未创建时返回 null。 */
export async function findPublishRun(token, owner, repo, branch, commitSha, { fetchImpl } = {}) {
  const data = await githubRequest(
    token, 'GET',
    `/repos/${owner}/${repo}/actions/runs?branch=${encodeURIComponent(branch)}&event=push&per_page=30`,
    { fetchImpl }
  );
  const runs = Array.isArray(data?.workflow_runs) ? data.workflow_runs : [];
  return runs.find((run) => run.head_sha === commitSha) || null;
}
