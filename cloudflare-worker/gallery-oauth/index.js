/**
 * Gallery GitHub OAuth Worker（仅管理员登录，方案参考同作者的 HomePage）
 *
 * 作用：
 * 1. 用服务端保存的 Client Secret 把 GitHub 授权码换成 access token
 * 2. 只允许 ADMIN_USERS 中的 GitHub 用户名登录（个人站点，无注册、无游客）
 * 3. 支持 refresh_token 续期；刷新时同样重新校验管理员身份
 * 4. token 返回给 Gallery 后台页面，由管理员浏览器调用 GitHub Git Data API 写入配置的内容分支（本仓库为 main）
 *
 * 环境变量 / Secret（详见同目录 README.md）：
 * - GITHUB_CLIENT_ID      Gallery 专用 GitHub OAuth App Client ID（普通变量）
 * - GITHUB_CLIENT_SECRET  对应 Client Secret（务必用 Secret 保存）
 * - ALLOWED_ORIGINS       允许调用 Worker 的后台 Origin，英文逗号分隔，带协议且不带结尾斜杠
 *                         例如 https://image.gw124.com,http://localhost:8000
 * - ADMIN_USERS           允许登录的 GitHub 用户名，英文逗号分隔，例如 GWen124
 * - GALLERY_GUEST_UPLOAD_TOKEN  可选 Secret：免登录上传用的 GitHub Fine-grained PAT（仅本仓库 Contents: Read and write）
 * - GALLERY_GUEST_REPO / GALLERY_GUEST_BRANCH 可选，默认 gw124/Gallery 与 main
 * - GUEST_MAX_FILE_MB / GUEST_MAX_FILES_PER_HOUR / GUEST_MAX_MB_PER_HOUR 可选访客上传限制
 *
 * 注意：本 Worker 不保存媒体、不持有 GitHub 写入 token；它只做 OAuth 换票与白名单校验。
 * 建议为 Gallery 单独创建 OAuth App，不要复用其它站点的 Client Secret。
 */

const BASE_CORS_HEADERS = {
  'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type',
};

function parseList(value) {
  if (!value || typeof value !== 'string') return [];
  return value.split(',').map((item) => item.trim()).filter(Boolean);
}

function parseUserList(value) {
  return parseList(value).map((item) => item.toLowerCase());
}

function isAllowedOrigin(origin, env) {
  return Boolean(origin) && parseList(env.ALLOWED_ORIGINS).includes(origin);
}

function handleCORS(request, env) {
  const origin = request.headers.get('Origin');
  if (isAllowedOrigin(origin, env)) {
    return {
      ...BASE_CORS_HEADERS,
      'Access-Control-Allow-Origin': origin,
      'Vary': 'Origin',
    };
  }
  return { ...BASE_CORS_HEADERS };
}

function jsonResponse(payload, status, request, env) {
  return new Response(JSON.stringify(payload), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
      ...handleCORS(request, env),
    },
  });
}

async function readJsonBody(request) {
  try {
    const body = await request.json();
    return body && typeof body === 'object' && !Array.isArray(body) ? body : null;
  } catch {
    return null;
  }
}

async function fetchGitHubUsername(accessToken) {
  const response = await fetch('https://api.github.com/user', {
    headers: {
      Authorization: `Bearer ${accessToken}`,
      Accept: 'application/vnd.github+json',
      'X-GitHub-Api-Version': '2022-11-28',
      'User-Agent': 'Gallery-OAuth-Worker',
    },
  });

  if (!response.ok) return { ok: false, status: response.status };

  const data = await response.json().catch(() => null);
  if (!data || typeof data.login !== 'string' || !data.login) {
    return { ok: false, status: 400 };
  }
  return { ok: true, username: data.login };
}

async function requestToken(payload, env) {
  let response;
  try {
    response = await fetch('https://github.com/login/oauth/access_token', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json',
        'User-Agent': 'Gallery-OAuth-Worker',
      },
      body: JSON.stringify({ client_id: env.GITHUB_CLIENT_ID, client_secret: env.GITHUB_CLIENT_SECRET, ...payload }),
    });
  } catch {
    return { ok: false, status: 502, error: 'GitHub 授权服务暂时不可用' };
  }

  if (!response.ok) {
    return { ok: false, status: 502, error: 'GitHub 授权服务暂时不可用' };
  }

  const data = await response.json().catch(() => null);
  if (!data || data.error || typeof data.access_token !== 'string' || !data.access_token) {
    return { ok: false, status: 400, error: data?.error_description || data?.error || '获取访问令牌失败' };
  }
  return { ok: true, data };
}

function tokenPayload(data) {
  return {
    access_token: data.access_token,
    token_type: data.token_type,
    scope: data.scope,
    refresh_token: data.refresh_token,
    expires_in: data.expires_in,
  };
}

async function handleCallback(request, env) {
  const body = await readJsonBody(request);
  const code = body?.code;
  if (typeof code !== 'string' || !code) {
    return jsonResponse({ error: '缺少授权码' }, 400, request, env);
  }

  const tokenResult = await requestToken({
    code,
    ...(typeof body.redirect_uri === 'string' && body.redirect_uri ? { redirect_uri: body.redirect_uri } : {}),
  }, env);
  if (!tokenResult.ok) {
    return jsonResponse({ error: tokenResult.error }, tokenResult.status, request, env);
  }

  const userResult = await fetchGitHubUsername(tokenResult.data.access_token);
  if (!userResult.ok) {
    return jsonResponse({ error: '获取 GitHub 用户信息失败' }, 400, request, env);
  }

  if (!parseUserList(env.ADMIN_USERS).includes(userResult.username.toLowerCase())) {
    return jsonResponse({ error: `UNAUTHORIZED:${userResult.username}` }, 403, request, env);
  }

  return jsonResponse(tokenPayload(tokenResult.data), 200, request, env);
}

async function handleRefresh(request, env) {
  const body = await readJsonBody(request);
  const refreshToken = body?.refresh_token;
  if (typeof refreshToken !== 'string' || !refreshToken) {
    return jsonResponse({ error: '缺少 refresh_token' }, 400, request, env);
  }

  const tokenResult = await requestToken({
    grant_type: 'refresh_token',
    refresh_token: refreshToken,
  }, env);
  if (!tokenResult.ok) {
    return jsonResponse({ error: tokenResult.error }, tokenResult.status, request, env);
  }

  const userResult = await fetchGitHubUsername(tokenResult.data.access_token);
  if (!userResult.ok) {
    return jsonResponse({ error: '校验 GitHub 用户信息失败' }, 400, request, env);
  }

  if (!parseUserList(env.ADMIN_USERS).includes(userResult.username.toLowerCase())) {
    return jsonResponse({ error: `UNAUTHORIZED:${userResult.username}` }, 403, request, env);
  }

  return jsonResponse(tokenPayload(tokenResult.data), 200, request, env);
}

/* ============================================================================================================
 * 免登录上传（Gallery 访客上传）
 * - 由服务端 Secret GALLERY_GUEST_UPLOAD_TOKEN（建议 Fine-grained PAT，仅 gw124/Gallery Contents: Read and write）
 *   代为创建 Git blob/tree/commit；浏览器永远拿不到该 token。
 * - 仅允许 config.json 的 guest-upload 中明确开启的相册；空验证串=无需密码，非空必须通过 PBKDF2 校验。
 * - 不接受 SVG；文件名清理、大小限制、内存级失败次数/上传配额限流。无 KV/D1 时为尽力限流。
 * ============================================================================================================ */
export const GUEST_IMAGE_EXTENSIONS = Object.freeze(['.jpg', '.jpeg', '.png', '.gif', '.bmp', '.webp', '.tiff']);
export const GUEST_VIDEO_EXTENSIONS = Object.freeze(['.mp4', '.avi', '.mov', '.wmv', '.flv', '.webm', '.mkv', '.m4v']);
const GUEST_IMAGE_SET = new Set(GUEST_IMAGE_EXTENSIONS);
const GUEST_VIDEO_SET = new Set(GUEST_VIDEO_EXTENSIONS);
const GUEST_DEFAULT_MAX_MB = 25;
const guestPasswordFailures = new Map();
const guestUploadUsage = new Map();

export function guestExtensionOf(filename) {
  const base = String(filename ?? '').toLowerCase();
  const index = base.lastIndexOf('.');
  return index > 0 ? base.slice(index) : '';
}

/** 访客文件名清理：去目录、替换敏感字符、保留 Unicode/空格，扩展名小写；仅栅格图片与常见视频。 */
export function sanitizeGuestFileName(input) {
  let raw = String(input ?? '').normalize('NFC').split(/[\\/]/).pop() || '';
  raw = raw.replace(/[\u0000-\u001f\u007f:*?"<>|]/g, '_').replace(/\s+/g, ' ').trim().replace(/^\.+/, '').trim();
  if (!raw) throw new Error('文件名不能为空');
  const dot = raw.lastIndexOf('.');
  if (dot <= 0) throw new Error('访客上传只支持栅格图片与常见视频');
  const ext = raw.slice(dot).toLowerCase();
  if (!GUEST_IMAGE_SET.has(ext) && !GUEST_VIDEO_SET.has(ext)) throw new Error('该文件格式不允许免登录上传（不接受 SVG、网页或可执行文件）');
  let stem = raw.slice(0, dot);
  const chars = Array.from(stem);
  if (chars.length > 160) stem = chars.slice(0, 160).join('').trim();
  if (!stem || stem === '.' || stem === '..') throw new Error('清理后的文件名为空');
  return stem + ext;
}

/** 不与已有路径冲突（忽略大小写）；同名自动追加 -2、-3… */
export function uniqueGuestUploadName(album, filename, existingPaths = []) {
  const lower = new Set(Array.from(existingPaths, (path) => String(path).toLowerCase()));
  const ext = guestExtensionOf(filename);
  const stem = filename.slice(0, filename.length - ext.length);
  for (let i = 1; i < 10000; i++) {
    const candidate = i === 1 ? filename : `${stem}-${i}${ext}`;
    const path = `${album}/${candidate}`;
    if (!lower.has(path.toLowerCase())) return { path, name: candidate };
  }
  throw new Error('无法生成不重复的文件名');
}

function base64UrlToBytes(text) {
  const padded = String(text).replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - String(text).length % 4) % 4);
  const binary = atob(padded);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

export function isValidGuestVerifier(value) {
  if (value === '') return true;
  if (typeof value !== 'string') return false;
  const parts = value.split('$');
  if (parts.length !== 4 || parts[0] !== 'pbkdf2-sha256') return false;
  const iterations = Number(parts[1]);
  return Number.isInteger(iterations) && iterations >= 1000 && iterations <= 600000 && parts[2].length >= 16 && parts[3].length >= 32;
}

/** 与后台 admin/lib/guest-upload-settings.mjs 完全相同的 PBKDF2-HMAC-SHA256 验证。 */
export async function verifyGuestPassword(verifier, password, subtle = globalThis.crypto?.subtle) {
  if (verifier === '') return true;
  if (!isValidGuestVerifier(verifier) || !subtle) return false;
  const [, iterText, saltText, hashText] = verifier.split('$');
  try {
    const material = await subtle.importKey('raw', new TextEncoder().encode(String(password ?? '')), 'PBKDF2', false, ['deriveBits']);
    const bits = new Uint8Array(await subtle.deriveBits({ name: 'PBKDF2', salt: base64UrlToBytes(saltText), iterations: Number(iterText), hash: 'SHA-256' }, material, 256));
    const expected = base64UrlToBytes(hashText);
    if (bits.length !== expected.length) return false;
    let diff = 0;
    for (let i = 0; i < bits.length; i++) diff |= bits[i] ^ expected[i];
    return diff === 0;
  } catch { return false; }
}

function bytesToBase64(bytes) {
  let binary = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) binary += String.fromCharCode.apply(null, bytes.subarray(i, i + chunk));
  return btoa(binary);
}

function decodeBase64Utf8(text) {
  const binary = atob(String(text).replace(/\s+/g, ''));
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return new TextDecoder().decode(bytes);
}

function guestRepoConfig(env) {
  const full = String(env.GALLERY_GUEST_REPO || 'gw124/Gallery').trim();
  const [owner, ...rest] = full.split('/');
  const repo = rest.join('/');
  return { owner, repo: repo || 'Gallery', branch: String(env.GALLERY_GUEST_BRANCH || 'main').trim() || 'main' };
}

async function githubFetch(token, path, { method = 'GET', body } = {}) {
  const headers = { Accept: 'application/vnd.github+json', Authorization: `Bearer ${token}`, 'X-GitHub-Api-Version': '2022-11-28', 'User-Agent': 'Gallery-Guest-Upload' };
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  const response = await fetch(`https://api.github.com${path}`, { method, headers, body: body !== undefined ? JSON.stringify(body) : undefined });
  const text = await response.text();
  let data = null;
  try { data = text ? JSON.parse(text) : null; } catch { data = null; }
  return { ok: response.ok, status: response.status, data, message: data && typeof data.message === 'string' ? data.message : '' };
}

async function readGuestUploadConfig(env, token) {
  const { owner, repo, branch } = guestRepoConfig(env);
  const result = await githubFetch(token, `/repos/${owner}/${repo}/contents/config.json?ref=${encodeURIComponent(branch)}`);
  if (!result.ok || !result.data || typeof result.data.content !== 'string') throw new Error('无法读取画廊配置');
  const config = JSON.parse(decodeBase64Utf8(result.data.content));
  const map = config && config['guest-upload'];
  return map && typeof map === 'object' && !Array.isArray(map) ? map : null;
}

function pruneGuestMap(map, now, windowMs) {
  for (const [key, value] of map) {
    const kept = Array.isArray(value) ? value.filter((entry) => now - entry.at < windowMs) : value.filter((at) => now - at < windowMs);
    if (kept.length) map.set(key, kept); else map.delete(key);
  }
}

export function guestUploadPolicy(env) {
  const maxFileMB = Math.min(50, Math.max(1, Number(env.GUEST_MAX_FILE_MB) || GUEST_DEFAULT_MAX_MB));
  return {
    maxFileMB,
    maxFileBytes: Math.round(maxFileMB * 1024 * 1024),
    maxFilesPerHour: Math.max(1, Number(env.GUEST_MAX_FILES_PER_HOUR) || 30),
    maxMBPerHour: Math.max(1, Number(env.GUEST_MAX_MB_PER_HOUR) || 300),
  };
}

function guestError(message, status, request, env, extra = {}) { return jsonResponse({ error: message, ...extra }, status, request, env); }

async function handleGuestUpload(request, env) {
  const token = String(env.GALLERY_GUEST_UPLOAD_TOKEN || '').trim();
  if (!token) return guestError('免登录上传服务尚未配置上传令牌，请联系站点管理员', 503, request, env);
  const policy = guestUploadPolicy(env);
  const contentLength = Number(request.headers.get('Content-Length') || 0);
  if (contentLength > policy.maxFileBytes + 1024 * 1024) return guestError(`文件超过 ${policy.maxFileMB}MB 的免登录上传上限`, 413, request, env);
  let form;
  try { form = await request.formData(); } catch { return guestError('上传请求格式无效', 400, request, env); }
  const album = String(form.get('album') || '').trim();
  const password = typeof form.get('password') === 'string' ? form.get('password') : '';
  const file = form.get('file');
  if (!album || album.length > 80 || album.includes('/') || album.includes('\\') || album.startsWith('.')) return guestError('目标相册名无效', 400, request, env);
  if (!file || typeof file === 'string') return guestError('请选择要上传的文件', 400, request, env);
  if (password.length > 256) return guestError('访问密码不正确', 401, request, env);
  let guestMap;
  try { guestMap = await readGuestUploadConfig(env, token); }
  catch { return guestError('暂时无法读取画廊上传设置，请稍后再试', 502, request, env); }
  if (!guestMap || !Object.prototype.hasOwnProperty.call(guestMap, album)) return guestError('该相册未开放免登录上传', 403, request, env);
  const verifier = guestMap[album];
  if (typeof verifier !== 'string' || (verifier !== '' && !isValidGuestVerifier(verifier))) return guestError('该相册的免登录上传密码配置无效，已拒绝上传', 503, request, env);
  const ip = request.headers.get('CF-Connecting-IP') || 'unknown';
  const failureKey = `${ip}|${album}`;
  const now = Date.now();
  pruneGuestMap(guestPasswordFailures, now, 10 * 60 * 1000);
  const failures = guestPasswordFailures.get(failureKey) || [];
  if (verifier !== '' && failures.length >= 8) return guestError('密码尝试次数过多，请稍后再试', 429, request, env, { retryAfterSeconds: 600 });
  if (verifier !== '') {
    const valid = await verifyGuestPassword(verifier, password);
    if (!valid) {
      failures.push(now); guestPasswordFailures.set(failureKey, failures);
      return guestError('访问密码不正确', 401, request, env);
    }
    guestPasswordFailures.delete(failureKey);
  }
  let filename;
  try { filename = sanitizeGuestFileName(file.name || ''); } catch (error) { return guestError(error.message, 400, request, env); }
  if (!Number.isFinite(file.size) || file.size <= 0) return guestError('文件为空或大小无效', 400, request, env);
  if (file.size > policy.maxFileBytes) return guestError(`文件超过 ${policy.maxFileMB}MB 的免登录上传上限`, 413, request, env);
  pruneGuestMap(guestUploadUsage, now, 60 * 60 * 1000);
  const usage = guestUploadUsage.get(ip) || [];
  if (usage.length >= policy.maxFilesPerHour) return guestError('本小时免登录上传次数已达上限，请稍后再试', 429, request, env);
  if (usage.reduce((sum, entry) => sum + entry.bytes, 0) + file.size > policy.maxMBPerHour * 1024 * 1024) return guestError('本小时免登录上传流量已达上限，请稍后再试', 429, request, env);
  let bytes;
  try { bytes = new Uint8Array(await file.arrayBuffer()); } catch { return guestError('读取上传文件失败', 400, request, env); }
  if (bytes.length !== file.size || bytes.length > policy.maxFileBytes) return guestError('文件大小校验失败', 413, request, env);
  const base64 = bytesToBase64(bytes);
  const { owner, repo, branch } = guestRepoConfig(env);
  const apiBase = `/repos/${owner}/${repo}`;
  for (let attempt = 1; attempt <= 3; attempt++) {
    try {
      const ref = await githubFetch(token, `${apiBase}/git/ref/heads/${branch.split('/').map(encodeURIComponent).join('/')}`);
      if (!ref.ok || !ref.data?.object?.sha) return guestError('上传服务暂时不可用', 502, request, env);
      const headSha = ref.data.object.sha;
      const commit = await githubFetch(token, `${apiBase}/git/commits/${headSha}`);
      const treeSha = commit.data?.tree?.sha;
      if (!treeSha) return guestError('上传服务暂时不可用', 502, request, env);
      const tree = await githubFetch(token, `${apiBase}/git/trees/${treeSha}?recursive=1`);
      if (!tree.ok || !Array.isArray(tree.data?.tree) || tree.data.truncated) return guestError('仓库文件树不可用，请稍后再试', 502, request, env);
      const existingPaths = tree.data.tree.filter((entry) => entry.type === 'blob').map((entry) => entry.path);
      const unique = uniqueGuestUploadName(album, filename, existingPaths);
      const blob = await githubFetch(token, `${apiBase}/git/blobs`, { method: 'POST', body: { content: base64, encoding: 'base64' } });
      if (!blob.ok || typeof blob.data?.sha !== 'string') return guestError('保存文件内容失败，请稍后再试', 502, request, env);
      const newTree = await githubFetch(token, `${apiBase}/git/trees`, { method: 'POST', body: { base_tree: treeSha, tree: [{ path: unique.path, mode: '100644', type: 'blob', sha: blob.data.sha }] } });
      if (!newTree.ok || typeof newTree.data?.sha !== 'string') return guestError('生成提交目录失败，请稍后再试', 502, request, env);
      const message = `Guest upload: ${unique.name} to ${album}${verifier ? ' (password protected)' : ' (open)'} via Gallery guest upload`;
      const newCommit = await githubFetch(token, `${apiBase}/git/commits`, { method: 'POST', body: { message, tree: newTree.data.sha, parents: [headSha] } });
      if (!newCommit.ok || typeof newCommit.data?.sha !== 'string') return guestError('创建上传提交失败，请稍后再试', 502, request, env);
      const update = await githubFetch(token, `${apiBase}/git/refs/heads/${branch.split('/').map(encodeURIComponent).join('/')}`, { method: 'PATCH', body: { sha: newCommit.data.sha, force: false } });
      if (!update.ok) {
        if ((update.status === 409 || update.status === 422) && attempt < 3) { await new Promise((resolve) => setTimeout(resolve, 180 * attempt)); continue; }
        if (update.status === 403 || update.status === 404) return guestError('上传服务没有写入仓库的权限，请联系站点管理员', 502, request, env);
        return guestError('保存上传提交失败，请稍后再试', 502, request, env);
      }
      usage.push({ at: now, bytes: bytes.length }); guestUploadUsage.set(ip, usage);
      return jsonResponse({ ok: true, album, name: unique.name, path: unique.path, commitSha: newCommit.data.sha }, 201, request, env);
    } catch { if (attempt === 3) return guestError('免登录上传服务暂时不可用，请稍后再试', 502, request, env); await new Promise((resolve) => setTimeout(resolve, 180 * attempt)); }
  }
  return guestError('上传冲突重试次数已用尽，请稍后再试', 409, request, env);
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const origin = request.headers.get('Origin');

    if (request.method === 'OPTIONS') {
      return new Response(null, { status: 204, headers: handleCORS(request, env) });
    }

    if (url.pathname === '/health' && request.method === 'GET') {
      return jsonResponse({ status: 'ok', guestUpload: Boolean(String(env.GALLERY_GUEST_UPLOAD_TOKEN || '').trim()) }, 200, request, env);
    }

    if (url.pathname === '/guest-upload') {
      if (request.method !== 'POST') return jsonResponse({ error: 'Method Not Allowed' }, 405, request, env);
      if (origin && !isAllowedOrigin(origin, env)) return jsonResponse({ error: 'ORIGIN_NOT_ALLOWED' }, 403, request, env);
      try { return await handleGuestUpload(request, env); }
      catch { return jsonResponse({ error: '免登录上传服务暂时不可用，请稍后再试' }, 500, request, env); }
    }

    if (url.pathname !== '/callback' && url.pathname !== '/refresh') {
      return jsonResponse({ error: 'Not Found' }, 404, request, env);
    }
    if (request.method !== 'POST') {
      return jsonResponse({ error: 'Method Not Allowed' }, 405, request, env);
    }

    // 浏览器跨域来源白名单（仅允许自己的站点/本地开发地址调用）
    if (origin && !isAllowedOrigin(origin, env)) {
      return jsonResponse({ error: 'ORIGIN_NOT_ALLOWED' }, 403, request, env);
    }

    if (!env.GITHUB_CLIENT_ID || !env.GITHUB_CLIENT_SECRET) {
      return jsonResponse({ error: '服务端缺少 GitHub OAuth 密钥配置' }, 500, request, env);
    }
    if (parseUserList(env.ADMIN_USERS).length === 0) {
      return jsonResponse({ error: '服务端未配置管理员白名单（ADMIN_USERS）' }, 500, request, env);
    }

    try {
      return url.pathname === '/callback'
        ? await handleCallback(request, env)
        : await handleRefresh(request, env);
    } catch {
      return jsonResponse({ error: '服务器内部错误，请稍后重试' }, 500, request, env);
    }
  },
};
