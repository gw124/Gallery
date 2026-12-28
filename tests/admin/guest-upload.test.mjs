import test from 'node:test';
import assert from 'node:assert/strict';
import {
  GUEST_UPLOAD_KEY,
  PBKDF2_ITERATIONS,
  validateGuestUploadPassword,
  isValidGuestUploadVerifier,
  readGuestUploadConfig,
  hashGuestUploadPassword,
  verifyGuestUploadPassword,
  buildGuestUploadConfig,
} from '../../admin/lib/guest-upload-settings.mjs';
import worker, {
  sanitizeGuestFileName,
  uniqueGuestUploadName,
  verifyGuestPassword,
  isValidGuestVerifier,
  guestUploadPolicy,
} from '../../cloudflare-worker/gallery-oauth/index.js';

test('访客上传密码：留空不设置、1–128 字符、随机盐 PBKDF2 哈希且不保存明文', async () => {
  assert.equal(validateGuestUploadPassword(''), '');
  assert.equal(validateGuestUploadPassword('1'), '1');
  assert.equal(validateGuestUploadPassword('a'), 'a');
  assert.equal(validateGuestUploadPassword('临时密码'), '临时密码');
  for (const bad of ['x'.repeat(129), '12\n34', 123]) assert.throws(() => validateGuestUploadPassword(bad), Error, String(bad));
  assert.equal(validateGuestUploadPassword('  Temp pass  '), '  Temp pass  ');
  assert.equal(PBKDF2_ITERATIONS, 120000);
  const first = await hashGuestUploadPassword('Temp-2026', { iterations: 2000 });
  const second = await hashGuestUploadPassword('Temp-2026', { iterations: 2000 });
  assert.notEqual(first, second, '每次使用不同随机盐');
  assert.match(first, /^pbkdf2-sha256\$2000\$[A-Za-z0-9_-]{22}\$[A-Za-z0-9_-]{43}$/);
  assert.equal(first.includes('Temp-2026'), false);
  assert.equal(isValidGuestUploadVerifier(first), true);
  assert.equal(isValidGuestUploadVerifier(''), true);
  for (const bad of ['plain', 'md5$abc', 'pbkdf2-sha256$10$abc$def', 'pbkdf2-sha256$999999$aaaaaaaaaaaaaaaa$bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb', null]) assert.equal(isValidGuestUploadVerifier(bad), false);
  assert.equal(await verifyGuestUploadPassword(first, 'Temp-2026'), true);
  assert.equal(await verifyGuestUploadPassword(first, 'temp-2026'), false);
  assert.equal(await verifyGuestUploadPassword('', 'anything'), true);
});

test('后台与 Worker 的哈希/验证实现互通，访问密码错误或缺失被拒绝', async () => {
  const hash = await hashGuestUploadPassword('Shared-Secret-42', { iterations: 1500 });
  assert.equal(isValidGuestVerifier(hash), true);
  assert.equal(await verifyGuestPassword(hash, 'Shared-Secret-42'), true);
  assert.equal(await verifyGuestPassword(hash, 'Shared-Secret-43'), false);
  assert.equal(await verifyGuestPassword(hash, ''), false);
  assert.equal(await verifyGuestPassword('', 'no password needed'), true);
  assert.equal(await verifyGuestPassword('broken-verifier', 'anything'), false);
});

test('免登录上传设置只读写合法条目，合并时保留顺序、关掉取消、新密码才哈希', async () => {
  const existing = await hashGuestUploadPassword('existing-pass', { iterations: 1200 });
  const config = { [GUEST_UPLOAD_KEY]: { Temp: '', Vault: existing, Bad: 'plain', '../bad': '' } };
  assert.deepEqual(readGuestUploadConfig(config), { Temp: '', Vault: existing });
  assert.deepEqual(readGuestUploadConfig({ 'guest-upload': [] }), {});
  const result = await buildGuestUploadConfig([
    { album: 'Temp', enabled: true, verifier: '', newPassword: '' },
    { album: 'Vault', enabled: true, verifier: existing, newPassword: '' },
    { album: 'Private', enabled: false, verifier: existing, newPassword: 'ignored' },
    { album: 'NewAlbum', enabled: true, verifier: '', newPassword: 'new-password-9' },
  ], { iterations: 1300 });
  assert.deepEqual(Object.keys(result), ['Temp', 'Vault', 'NewAlbum']);
  assert.equal(result.Temp, '');
  assert.equal(result.Vault, existing, '未改密码时保留原哈希，不重新哈希');
  assert.equal(await verifyGuestPassword(result.NewAlbum, 'new-password-9'), true);
  assert.equal(isValidGuestUploadVerifier(result.NewAlbum), true);
  const oneDigit = await buildGuestUploadConfig([{ album: 'OneDigit', enabled: true, newPassword: '1' }], { iterations: 1300 });
  assert.equal(await verifyGuestPassword(oneDigit.OneDigit, '1'), true);
  assert.equal(await verifyGuestPassword(oneDigit.OneDigit, '2'), false);
  await assert.rejects(() => buildGuestUploadConfig([{ album: 'Temp', enabled: true, newPassword: 'x'.repeat(129) }]), /不能超过 128/);
  await assert.rejects(() => buildGuestUploadConfig([{ album: 'Temp', enabled: true, verifier: 'broken' }]), /记录无效/);
});

test('Worker 文件名清理与同名避让：只接受栅格图片/视频，不接受 SVG/网页/脚本', () => {
  assert.equal(sanitizeGuestFileName('C:\\fakepath\\旅行 Photo.PNG'), '旅行 Photo.png');
  assert.equal(sanitizeGuestFileName('clip.MP4'), 'clip.mp4');
  for (const bad of ['x.svg', 'x.SVG', 'x.html', 'x.js', 'x.php', 'x.jpg.exe', 'x', '', '.png']) assert.throws(() => sanitizeGuestFileName(bad), Error, bad);
  assert.deepEqual(uniqueGuestUploadName('Temp', 'photo.png', ['Temp/photo.png', 'Temp/Photo-2.png']), { path: 'Temp/photo-3.png', name: 'photo-3.png' });
  assert.deepEqual(uniqueGuestUploadName('Temp', 'fresh.jpg', ['Other/fresh.jpg']), { path: 'Temp/fresh.jpg', name: 'fresh.jpg' });
  assert.deepEqual(guestUploadPolicy({ GUEST_MAX_FILE_MB: '999', GUEST_MAX_FILES_PER_HOUR: '5', GUEST_MAX_MB_PER_HOUR: '40' }), { maxFileMB: 50, maxFileBytes: 50 * 1024 * 1024, maxFilesPerHour: 5, maxMBPerHour: 40 });
  assert.equal(guestUploadPolicy({}).maxFileMB, 25);
});

function mockWorkerFetch(config, state) {
  const json = (payload, status = 200) => new Response(JSON.stringify(payload), { status, headers: { 'Content-Type': 'application/json' } });
  return async (url, init = {}) => {
    const u = new URL(url); const path = u.pathname; const method = init.method || 'GET'; const body = init.body ? JSON.parse(init.body) : undefined;
    state.calls.push([method, path]);
    if (method === 'GET' && path === '/repos/gw124/Gallery/contents/config.json') return json({ content: Buffer.from(JSON.stringify(config)).toString('base64') });
    if (method === 'GET' && path === '/repos/gw124/Gallery/git/ref/heads/main') return json({ object: { sha: 'head1' } });
    if (method === 'GET' && path === '/repos/gw124/Gallery/git/commits/head1') return json({ tree: { sha: 'tree1' } });
    if (method === 'GET' && path === '/repos/gw124/Gallery/git/trees/tree1') return json({ tree: [{ path: 'Temp/existing.png', type: 'blob', sha: 'old' }, { path: 'Other/o.png', type: 'blob', sha: 'x' }], truncated: false });
    if (method === 'POST' && path === '/repos/gw124/Gallery/git/blobs') { state.blobs.push(body); return json({ sha: 'newblob' }, 201); }
    if (method === 'POST' && path === '/repos/gw124/Gallery/git/trees') { state.trees.push(body); return json({ sha: 'tree2' }, 201); }
    if (method === 'POST' && path === '/repos/gw124/Gallery/git/commits') { state.commits.push(body); return json({ sha: 'commit2' }, 201); }
    if (method === 'PATCH' && path === '/repos/gw124/Gallery/git/refs/heads/main') { state.patch = body; return json({ object: { sha: 'commit2' } }); }
    return json({ message: `unexpected ${method} ${path}` }, 500);
  };
}
function guestRequest(album, name, bytes, password, ip = '203.0.113.7') {
  const form = new FormData();
  form.append('album', album);
  if (password !== undefined) form.append('password', password);
  form.append('file', new File([bytes], name, { type: 'application/octet-stream' }));
  return new Request('https://githb-gallery.example.workers.dev/guest-upload', { method: 'POST', body: form, headers: { Origin: 'https://image.gw124.com', 'CF-Connecting-IP': ip } });
}

test('Worker 免登录上传：无密码相册经服务端令牌创建 blob/tree/commit/ref，同名自动避让', async () => {
  const originalFetch = globalThis.fetch;
  const state = { calls: [], blobs: [], trees: [], commits: [] };
  const env = { ALLOWED_ORIGINS: 'https://image.gw124.com', GALLERY_GUEST_UPLOAD_TOKEN: 'server-only-token', ADMIN_USERS: 'GWen124' };
  globalThis.fetch = mockWorkerFetch({ 'guest-upload': { Temp: '' } }, state);
  try {
    const response = await worker.fetch(guestRequest('Temp', 'existing.PNG', new Uint8Array([137, 80, 78, 71]), '', '203.0.113.10'), env);
    assert.equal(response.status, 201);
    assert.equal(response.headers.get('Access-Control-Allow-Origin'), 'https://image.gw124.com');
    const data = await response.json();
    assert.equal(data.ok, true); assert.equal(data.album, 'Temp'); assert.equal(data.name, 'existing-2.png'); assert.equal(data.commitSha, 'commit2');
    assert.equal(state.blobs.length, 1); assert.equal(state.blobs[0].encoding, 'base64'); assert.equal(Buffer.from(state.blobs[0].content, 'base64').length, 4);
    assert.deepEqual(state.trees[0], { base_tree: 'tree1', tree: [{ path: 'Temp/existing-2.png', mode: '100644', type: 'blob', sha: 'newblob' }] });
    assert.match(state.commits[0].message, /Guest upload: existing-2\.png to Temp \(open\) via Gallery guest upload/);
    assert.deepEqual(state.commits[0].parents, ['head1']); assert.deepEqual(state.patch, { sha: 'commit2', force: false });
    assert.equal(JSON.stringify(state).includes('server-only-token'), false, 'token 只用于 Worker→GitHub 请求，不写入提交或响应');
  } finally { globalThis.fetch = originalFetch; }
});

test('Worker 免登录上传：密码相册校验、未开放相册、SVG 与缺令牌全部拒绝且不写仓库', async () => {
  const originalFetch = globalThis.fetch;
  const hash = await hashGuestUploadPassword('Open-Sesame-77', { iterations: 1200 });
  const state = { calls: [], blobs: [], trees: [], commits: [] };
  const env = { ALLOWED_ORIGINS: 'https://image.gw124.com', GALLERY_GUEST_UPLOAD_TOKEN: 'server-only-token', ADMIN_USERS: 'GWen124' };
  globalThis.fetch = mockWorkerFetch({ 'guest-upload': { Vault: hash, Temp: '' } }, state);
  try {
    const wrong = await worker.fetch(guestRequest('Vault', 'a.png', new Uint8Array([1]), 'wrong-password', '203.0.113.20'), env);
    assert.equal(wrong.status, 401); assert.match((await wrong.json()).error, /密码不正确/);
    const right = await worker.fetch(guestRequest('Vault', 'a.png', new Uint8Array([1]), 'Open-Sesame-77', '203.0.113.20'), env);
    assert.equal(right.status, 201); assert.match((await right.json()).name, /^a\.png$/);
    assert.match(state.commits[0].message, /\(password protected\)/);
    const closed = await worker.fetch(guestRequest('Other', 'a.png', new Uint8Array([1]), '', '203.0.113.21'), env);
    assert.equal(closed.status, 403); assert.match((await closed.json()).error, /未开放/);
    const before = state.calls.length;
    const svg = await worker.fetch(guestRequest('Temp', 'evil.svg', new Uint8Array([1]), '', '203.0.113.22'), env);
    assert.equal(svg.status, 400); assert.match((await svg.json()).error, /不允许免登录上传/); assert.equal(state.calls.length, before + 1, 'SVG 只读取配置，不进入 Git 写入步骤');
    const noToken = await worker.fetch(guestRequest('Temp', 'a.png', new Uint8Array([1]), '', '203.0.113.23'), { ...env, GALLERY_GUEST_UPLOAD_TOKEN: '' });
    assert.equal(noToken.status, 503); assert.match((await noToken.json()).error, /尚未配置上传令牌/);
    assert.equal(state.blobs.length, 1, '只有正确密码的那一次写入 blob');
  } finally { globalThis.fetch = originalFetch; }
});
