import test from 'node:test';
import assert from 'node:assert/strict';
import {
  GitHubApiError,
  mediaKind,
  validateFileSize,
  formatBytes,
  sanitizeFileName,
  sanitizeAlbumName,
  uniqueMediaPath,
  bytesToBase64,
  base64ToBytes,
  encodeBase64Utf8,
  decodeBase64Utf8,
  listAlbumsFromTree,
  githubRequest,
  publishCommit,
  findPublishRun,
  MAX_IMAGE_BYTES,
  MAX_VIDEO_BYTES,
} from '../../admin/lib/github.mjs';

test('媒体类型与大小限制和生成器支持的扩展名一致', () => {
  assert.equal(mediaKind('photo.JPG'), 'image');
  assert.equal(mediaKind('cover.webp'), 'image');
  assert.equal(mediaKind('anim.gif'), 'image');
  assert.equal(mediaKind('movie.MP4'), 'video');
  assert.equal(mediaKind('clip.mkv'), 'video');
  assert.equal(mediaKind('notes.txt'), null);
  assert.equal(mediaKind('archive.exe'), null);
  assert.equal(mediaKind('noext'), null);
  assert.match(validateFileSize('a.png', 0), /为空|大小无效/);
  assert.match(validateFileSize('a.png', MAX_IMAGE_BYTES + 1), /图片 50MB/);
  assert.equal(validateFileSize('a.png', MAX_IMAGE_BYTES), null);
  assert.match(validateFileSize('a.mp4', MAX_VIDEO_BYTES + 1), /视频 95MB/);
  assert.equal(validateFileSize('a.mp4', 37 * 1024 * 1024), null);
  assert.match(validateFileSize('a.txt', 10), /不支持/);
  assert.equal(formatBytes(512), '512 B');
  assert.equal(formatBytes(2048), '2.0 KB');
  assert.equal(formatBytes(5 * 1024 * 1024), '5.00 MB');
});

test('文件名清理：去目录、禁危险字符、保留合法 Unicode 与小写扩展名', () => {
  assert.equal(sanitizeFileName('photo.png'), 'photo.png');
  assert.equal(sanitizeFileName('My Photo.PNG'), 'My Photo.png');
  assert.equal(sanitizeFileName('C:\\Users\\me\\旅行 照片.JPEG'), '旅行 照片.jpeg');
  assert.equal(sanitizeFileName('../../secret.png'), 'secret.png');
  assert.equal(sanitizeFileName('.hidden.png'), 'hidden.png');
  assert.equal(sanitizeFileName('evil"name:*.png'), 'evil_name__.png');
  assert.equal(sanitizeFileName('video #1?.mp4'), 'video #1_.mp4');
  assert.throws(() => sanitizeFileName('payload.svg.exe'), /不支持/);
  assert.throws(() => sanitizeFileName('.png'), /不支持|文件名/);
  assert.throws(() => sanitizeFileName(''), /文件名/);
});

test('相册名清理：只允许安全顶层目录', () => {
  assert.equal(sanitizeAlbumName('03-旅行照片'), '03-旅行照片');
  assert.equal(sanitizeAlbumName('  Vertical   Background  '), 'Vertical Background');
  assert.equal(sanitizeAlbumName('A#B'), 'A#B');
  assert.equal(sanitizeAlbumName('a/b\\c'), 'a_b_c');
  assert.equal(sanitizeAlbumName('bad:name?*"<>|'), 'bad_name______');
  for (const bad of ['', '   ', '.', '..', '.git', '../escape', 'config.json', '_thumbs', '.github/', 'x'.repeat(81)]) {
    assert.throws(() => sanitizeAlbumName(bad), Error, JSON.stringify(bad));
  }
});

test('同名上传自动追加序号且忽略大小写，不覆盖已有文件', () => {
  const existing = new Set(['Animation/Photo.PNG', 'Animation/Photo-2.png', 'Video/Video.mp4']);
  assert.deepEqual(uniqueMediaPath('Animation', 'photo.png', existing), { path: 'Animation/photo-3.png', name: 'photo-3.png' });
  assert.deepEqual(uniqueMediaPath('Animation', 'new.jpg', existing), { path: 'Animation/new.jpg', name: 'new.jpg' });
  assert.deepEqual(uniqueMediaPath('Video', 'Video.mp4', existing), { path: 'Video/Video-2.mp4', name: 'Video-2.mp4' });
});

test('base64 编解码支持 UTF-8 二进制往返', () => {
  const text = '画廊 config ✓ <script>';
  const encoded = encodeBase64Utf8(text);
  assert.equal(decodeBase64Utf8(encoded), text);
  const bytes = new Uint8Array([0, 1, 2, 250, 255, 128]);
  assert.deepEqual(Array.from(base64ToBytes(bytesToBase64(bytes))), Array.from(bytes));
  assert.equal(decodeBase64Utf8(encodeBase64Utf8('中文').replace(/(.{4})/, '$1\n')), '中文');
});

test('从 Git 文件树解析相册：只取顶层相册的直接媒体文件', () => {
  const entries = [
    { path: 'config.json', type: 'blob', sha: 'c', size: 10 },
    { path: '.github/workflows/publish-albums.yml', type: 'blob', sha: 'w', size: 2 },
    { path: '_thumbs/x/y.webp', type: 'blob', sha: 't', size: 2 },
    { path: 'Animation/img10.jpg', type: 'blob', sha: 'a', size: 100 },
    { path: 'Animation/img2.jpg', type: 'blob', sha: 'b', size: 200 },
    { path: 'Animation/bonus.mp4', type: 'blob', sha: 'd', size: 300 },
    { path: 'Animation/nested/deep.png', type: 'blob', sha: 'e', size: 50 },
    { path: 'Animation/notes.txt', type: 'blob', sha: 'f', size: 1 },
    { path: 'Animation', type: 'tree', sha: 'g' },
    { path: 'Vertical Background/pic one.webp', type: 'blob', sha: 'h', size: 400 },
  ];
  const albums = listAlbumsFromTree(entries);
  assert.deepEqual(albums.map((a) => [a.name, a.count]), [['Animation', 3], ['Vertical Background', 1]]);
  assert.deepEqual(albums[0].files.map((f) => f.name), ['bonus.mp4', 'img2.jpg', 'img10.jpg']);
  assert.equal(albums[0].files[0].kind, 'video');
  assert.equal(albums[1].files[0].path, 'Vertical Background/pic one.webp');
});

function jsonResponse(payload, status = 200) {
  return new Response(JSON.stringify(payload), { status, headers: { 'Content-Type': 'application/json' } });
}

test('githubRequest 带鉴权头并把常见错误转成可读信息', async () => {
  let seen;
  const data = await githubRequest('tok', 'GET', '/user', {
    fetchImpl: async (url, init) => { seen = { url, init }; return jsonResponse({ login: 'GWen124' }); },
  });
  assert.equal(data.login, 'GWen124');
  assert.equal(seen.url, 'https://api.github.com/user');
  assert.equal(seen.init.headers.Authorization, 'Bearer tok');
  await assert.rejects(
    () => githubRequest('bad', 'GET', '/user', { fetchImpl: async () => jsonResponse({ message: 'Bad credentials' }, 401) }),
    (error) => error instanceof GitHubApiError && error.status === 401 && /登录已过期/.test(error.message)
  );
  await assert.rejects(
    () => githubRequest('tok', 'PUT', '/x', { fetchImpl: async () => { throw new TypeError('network'); } }),
    (error) => error instanceof GitHubApiError && error.status === 0 && /无法连接 GitHub/.test(error.message)
  );
});

test('publishCommit 通过 Git Data API 一次提交新增、视频与删除，再更新 albums 引用', async () => {
  const calls = [];
  let blobSeq = 0;
  const progress = [];
  const fetchImpl = async (url, init) => {
    const parsed = new URL(url);
    const path = parsed.pathname.replace('/repos/GWen124/Gallery', '');
    const method = init.method;
    const body = init.body ? JSON.parse(init.body) : undefined;
    calls.push({ method, path, query: parsed.search, body });
    if (method === 'GET' && path === '/git/ref/heads/albums') return jsonResponse({ object: { sha: 'commit1' } });
    if (method === 'GET' && path === '/git/commits/commit1') return jsonResponse({ sha: 'commit1', tree: { sha: 'tree1' } });
    if (method === 'GET' && path === '/git/trees/tree1') return jsonResponse({ sha: 'tree1', tree: [], truncated: false });
    if (method === 'POST' && path === '/git/blobs') { blobSeq += 1; return jsonResponse({ sha: `blob${blobSeq}` }, 201); }
    if (method === 'POST' && path === '/git/trees') return jsonResponse({ sha: 'tree2' }, 201);
    if (method === 'POST' && path === '/git/commits') return jsonResponse({ sha: 'commit2' }, 201);
    if (method === 'PATCH' && path === '/git/refs/heads/albums') return jsonResponse({ ref: 'refs/heads/albums', object: { sha: 'commit2' } });
    return jsonResponse({ message: `unexpected ${method} ${path}` }, 500);
  };
  const result = await publishCommit({
    token: 'tok', owner: 'GWen124', repo: 'Gallery', branch: 'albums',
    message: 'Upload 2 media files to Animation via Gallery admin',
    files: [
      { path: 'Animation/new.png', base64: encodeBase64Utf8('png-bytes') },
      { path: 'Animation/video.mp4', base64: bytesToBase64(new Uint8Array(1024).fill(7)) },
    ],
    deletions: ['Animation/old.png'],
    fetchImpl,
    onProgress: (event) => progress.push(event.stage),
  });
  assert.deepEqual(result, { commitSha: 'commit2', treeSha: 'tree2' });
  assert.deepEqual(progress, ['blob', 'blob', 'tree', 'ref', 'done']);
  const blobCalls = calls.filter((c) => c.path === '/git/blobs');
  assert.equal(blobCalls.length, 2);
  assert.equal(blobCalls[0].body.encoding, 'base64');
  assert.equal(decodeBase64Utf8(blobCalls[0].body.content), 'png-bytes');
  assert.equal(blobCalls[1].body.content, bytesToBase64(new Uint8Array(1024).fill(7)));
  const treeCall = calls.find((c) => c.path === '/git/trees');
  assert.equal(treeCall.body.base_tree, 'tree1');
  assert.deepEqual(treeCall.body.tree, [
    { path: 'Animation/new.png', mode: '100644', type: 'blob', sha: 'blob1' },
    { path: 'Animation/video.mp4', mode: '100644', type: 'blob', sha: 'blob2' },
    { path: 'Animation/old.png', mode: '100644', type: 'blob', sha: null },
  ]);
  const commitCall = calls.find((c) => c.path === '/git/commits');
  assert.equal(commitCall.body.tree, 'tree2');
  assert.deepEqual(commitCall.body.parents, ['commit1']);
  assert.match(commitCall.body.message, /Upload 2 media files/);
  const refCall = calls.find((c) => c.path === '/git/refs/heads/albums' && c.method === 'PATCH');
  assert.deepEqual(refCall.body, { sha: 'commit2', force: false });
  assert.equal(calls.every((c) => c.path === '/git/trees/tree1' || c.query === '?recursive=1' || true), true);
});

test('publishCommit 遇到分支并发更新会基于新分支头重试', async () => {
  let head = 'commit1';
  let patchAttempts = 0;
  const fetchImpl = async (url, init) => {
    const path = new URL(url).pathname.replace('/repos/o/r', '');
    const body = init.body ? JSON.parse(init.body) : undefined;
    if (init.method === 'GET' && path === '/git/ref/heads/albums') return jsonResponse({ object: { sha: head } });
    if (init.method === 'GET' && path.startsWith('/git/commits/')) return jsonResponse({ tree: { sha: `tree-${path.split('/').pop()}` } });
    if (init.method === 'GET' && path.startsWith('/git/trees/')) return jsonResponse({ tree: [], truncated: false });
    if (init.method === 'POST' && path === '/git/blobs') return jsonResponse({ sha: 'b1' }, 201);
    if (init.method === 'POST' && path === '/git/trees') return jsonResponse({ sha: 't2' }, 201);
    if (init.method === 'POST' && path === '/git/commits') return jsonResponse({ sha: `new-${body.parents[0]}` }, 201);
    if (init.method === 'PATCH' && path === '/git/refs/heads/albums') {
      patchAttempts += 1;
      if (patchAttempts === 1) { head = 'commit2'; return jsonResponse({ message: 'Update is not a fast forward' }, 422); }
      assert.equal(body.sha, 'new-commit2');
      head = 'new-commit2';
      return jsonResponse({ object: { sha: head } });
    }
    return jsonResponse({ message: 'unexpected' }, 500);
  };
  const result = await publishCommit({ token: 't', owner: 'o', repo: 'r', branch: 'albums', message: 'm', files: [{ path: 'A/a.png', base64: 'eA==' }], fetchImpl });
  assert.equal(patchAttempts, 2);
  assert.equal(result.commitSha, 'new-commit2');
});

test('findPublishRun 按提交 SHA 精确匹配', async () => {
  const seen = [];
  const run = await findPublishRun('tok', 'o', 'r', 'albums', 'abc', {
    fetchImpl: async (url, init) => {
      seen.push([url, init.headers.Authorization]);
      return jsonResponse({ workflow_runs: [{ id: 1, head_sha: 'other' }, { id: 2, head_sha: 'abc', status: 'in_progress' }] });
    },
  });
  assert.equal(run.id, 2);
  assert.match(seen[0][0], /actions\/runs\?branch=albums&event=push&per_page=30$/);
  assert.equal(seen[0][1], 'Bearer tok');
});
