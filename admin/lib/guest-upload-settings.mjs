/**
 * 免登录上传（访客上传）设置：按相册保存可选密码的加盐验证信息。
 * config.json 的 guest-upload 是 { "Temp": "" } 或 { "Temp": "pbkdf2-sha256$迭代次数$盐$哈希" }。
 * 空字符串表示该相册开放上传但不需要密码；非空值只保存 PBKDF2-HMAC-SHA256 结果，不保存明文。
 */
export const GUEST_UPLOAD_KEY = 'guest-upload';
export const PBKDF2_ITERATIONS = 120000;
export const MAX_GUEST_PASSWORD_LENGTH = 128;
const VERIFIER_RE = /^pbkdf2-sha256\$(\d+)\$([A-Za-z0-9_-]+)\$([A-Za-z0-9_-]+)$/;

function bytesToBase64Url(bytes) {
  let binary = '';
  for (let i = 0; i < bytes.length; i++) binary += String.fromCharCode(bytes[i]);
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}
function base64UrlToBytes(text) {
  const padded = String(text).replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - String(text).length % 4) % 4);
  const binary = atob(padded);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

/** 校验密码明文是否可作为新密码：留空表示不设置/清除；非空要求 4–128 个字符且不含控制字符。 */
export function validateGuestUploadPassword(password) {
  if (typeof password !== 'string') throw new Error('免登录上传密码必须是文本');
  if (!password) return '';
  if (password.length < 4) throw new Error('免登录上传密码至少 4 个字符；留空表示不设置密码');
  if (password.length > MAX_GUEST_PASSWORD_LENGTH) throw new Error(`免登录上传密码不能超过 ${MAX_GUEST_PASSWORD_LENGTH} 个字符`);
  if (/[\u0000-\u001f\u007f]/.test(password)) throw new Error('免登录上传密码不能包含控制字符');
  return password;
}

/** 校验已保存的验证串；空字符串合法（无密码）。 */
export function isValidGuestUploadVerifier(value) {
  if (value === '') return true;
  if (typeof value !== 'string') return false;
  const match = value.match(VERIFIER_RE);
  if (!match) return false;
  const iterations = Number(match[1]);
  return Number.isInteger(iterations) && iterations >= 1000 && iterations <= 600000 && match[2].length >= 16 && match[3].length >= 32;
}

/** 只读取格式合法的配置条目，忽略未知/畸形值；返回普通对象 album → verifier。 */
export function readGuestUploadConfig(config) {
  const raw = config && typeof config === 'object' ? config[GUEST_UPLOAD_KEY] : null;
  const result = {};
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return result;
  for (const [album, verifier] of Object.entries(raw)) {
    if (!album || album.includes('/') || album.includes('\\') || album.startsWith('.') || album.length > 80) continue;
    if (!isValidGuestUploadVerifier(verifier)) continue;
    result[album] = verifier;
  }
  return result;
}

/** 用 Web Crypto PBKDF2-HMAC-SHA256 生成随机盐验证串；浏览器与 Node 测试共用。 */
export async function hashGuestUploadPassword(password, { iterations = PBKDF2_ITERATIONS, subtle = globalThis.crypto?.subtle } = {}) {
  validateGuestUploadPassword(password);
  if (!password) throw new Error('空密码不会生成哈希');
  if (!subtle) throw new Error('当前环境不支持 Web Crypto，无法安全保存密码');
  const salt = new Uint8Array(16);
  globalThis.crypto.getRandomValues(salt);
  const material = await subtle.importKey('raw', new TextEncoder().encode(password), 'PBKDF2', false, ['deriveBits']);
  const bits = await subtle.deriveBits({ name: 'PBKDF2', salt, iterations, hash: 'SHA-256' }, material, 256);
  return `pbkdf2-sha256$${iterations}$${bytesToBase64Url(salt)}$${bytesToBase64Url(new Uint8Array(bits))}`;
}

/** 校验明文是否匹配验证串（供测试/本地复用；生产验证在 Cloudflare Worker 内完成）。 */
export async function verifyGuestUploadPassword(verifier, password, { subtle = globalThis.crypto?.subtle } = {}) {
  if (verifier === '') return true;
  const match = String(verifier).match(VERIFIER_RE);
  if (!match || !subtle) return false;
  const iterations = Number(match[1]);
  if (!Number.isInteger(iterations) || iterations < 1000 || iterations > 600000) return false;
  try {
    const material = await subtle.importKey('raw', new TextEncoder().encode(String(password)), 'PBKDF2', false, ['deriveBits']);
    const bits = new Uint8Array(await subtle.deriveBits({ name: 'PBKDF2', salt: base64UrlToBytes(match[2]), iterations, hash: 'SHA-256' }, material, 256));
    const expected = base64UrlToBytes(match[3]);
    if (bits.length !== expected.length) return false;
    let diff = 0;
    for (let i = 0; i < bits.length; i++) diff |= bits[i] ^ expected[i];
    return diff === 0;
  } catch { return false; }
}

/**
 * 把后台草稿合并成最终 guest-upload 配置（异步，仅对新输入明文做哈希）。
 * entries: [{album, enabled, verifier, newPassword}]
 * 返回 { Temp: '' } / { Temp: 'pbkdf2...' } / {}；保留 state.albums 的顺序。
 */
export async function buildGuestUploadConfig(entries, { iterations = PBKDF2_ITERATIONS } = {}) {
  if (!Array.isArray(entries)) throw new Error('免登录上传草稿格式无效');
  const result = {};
  const seen = new Set();
  for (const item of entries) {
    if (!item || typeof item.album !== 'string' || !item.album) throw new Error('免登录上传相册名无效');
    if (seen.has(item.album)) throw new Error(`相册“${item.album}”在免登录上传设置中重复`);
    seen.add(item.album);
    if (!item.enabled) continue;
    const plain = typeof item.newPassword === 'string' ? item.newPassword : '';
    if (plain) {
      result[item.album] = await hashGuestUploadPassword(plain, { iterations });
    } else {
      const verifier = typeof item.verifier === 'string' ? item.verifier : '';
      if (!isValidGuestUploadVerifier(verifier)) throw new Error(`相册“${item.album}”已有的免登录上传密码记录无效，请清除后重新设置`);
      result[item.album] = verifier;
    }
  }
  return result;
}
