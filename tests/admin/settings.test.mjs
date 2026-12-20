import test from 'node:test';
import assert from 'node:assert/strict';
import {
  formFromConfig,
  coverForAlbum,
  applyGallerySettings,
  serializeGalleryConfig,
  validateStartDate,
  validateStartYear,
  validateCover,
  validateAlbumOrder,
  replacePathReference,
  migrateRenamedPaths,
  DEFAULT_FAVICON,
  validateFavicon,
} from '../../admin/lib/settings.mjs';

function sampleConfig() {
  return {
    input: './', output: './build_output', title: 'Image Gallery', footer: 'IMAGE.GW124.TOP',
    'footer-link': 'https://image.gw124.com', 'start-date': '2025-10-01',
    'title-font': 'brand', 'footer-font': 'brand', 'global-font': 'brand',
    galleries: {
      Animation: { cover: 'https://image.gw124.com/Vertical Background/fd785455.jpeg' },
      Legacy: { cover: './Legacy/cover.jpg', note: 'keep' },
    },
  };
}

function validForm(overrides = {}) {
  return {
    title: 'Wen Gallery', footer: 'GALLERY.GW124.TOP', footerLink: 'https://image.gw124.com',
    startDate: '2024-06-01', startYear: '',
    covers: { Animation: 'https://cdn.example.com/a.jpg' }, ...overrides,
  };
}

test('读取现有配置为表单并保留带空格的合法远程封面', () => {
  const form = formFromConfig(sampleConfig());
  assert.equal(form.title, 'Image Gallery');
  assert.equal(form.startDate, '2025-10-01');
  assert.equal(form.startYear, '');
  assert.deepEqual(form.albumOrder, []);
  assert.equal('albumSort' in form, false);
  assert.equal('titleFont' in form, false);
  assert.deepEqual(form.fonts.header, { fontA: 'Noto Sans SC', fontB: 'Orbitron' });
  assert.equal(coverForAlbum(sampleConfig(), 'Animation'), 'https://image.gw124.com/Vertical Background/fd785455.jpeg');
  assert.equal(coverForAlbum(sampleConfig(), 'Missing'), '');
  assert.throws(() => formFromConfig([]), /顶层必须是对象/);
});

test('保存自定义设置：更新标题/页脚/日期/封面，清理旧字体字段并保留 input/output 与未知相册配置', () => {
  const original = sampleConfig();
  const next = applyGallerySettings(original, validForm({
    startYear: '2020',
    footerLink: 'mailto:me@example.com',
    covers: {
      Animation: '  ./Animation/custom.webp  ',
      Legacy: '',                 // 删除唯一字段 cover 后整个 Legacy 条目移除
      NewAlbum: '//cdn.example.com/new.png',
    },
  }));
  assert.equal(next.title, 'Wen Gallery');
  assert.equal(next.footer, 'GALLERY.GW124.TOP');
  assert.equal(next['footer-link'], 'mailto:me@example.com');
  assert.equal(next.input, './');
  assert.equal(next.output, './build_output');
  assert.equal(next['start-date'], '2024-06-01');
  assert.equal(next['start-year'], 2020);
  assert.equal(typeof next['start-year'], 'number');
  assert.equal('title-font' in next, false);
  assert.equal('footer-font' in next, false);
  assert.equal('global-font' in next, false);
  assert.deepEqual(next.galleries.Animation, { cover: './Animation/custom.webp' });
  // Legacy 清空 cover 后仍保留其它自定义键，不整条误删
  assert.deepEqual(next.galleries.Legacy, { note: 'keep' });
  assert.deepEqual(next.galleries.NewAlbum, { cover: '//cdn.example.com/new.png' });
  // 不修改传入对象
  assert.equal(original.galleries.Animation.cover, 'https://image.gw124.com/Vertical Background/fd785455.jpeg');
  assert.ok('Legacy' in original.galleries);
});

test('只改全局字段时保留未知相册和带其它自定义键的封面条目', () => {
  const original = sampleConfig();
  const next = applyGallerySettings(original, validForm({ covers: { Animation: '' } }));
  assert.equal(next.galleries.Animation, undefined);
  assert.deepEqual(next.galleries.Legacy, { cover: './Legacy/cover.jpg', note: 'keep' });
});

test('清空全部封面后移除 galleries；清空日期/年份后回退默认', () => {
  const original = { input: './', output: './out', galleries: { A: { cover: 'x.jpg' } } };
  const next = applyGallerySettings(original, validForm({ startDate: '', startYear: '', covers: { A: '' } }));
  assert.equal(next.galleries, undefined);
  assert.equal(next['start-date'], undefined);
  assert.equal(next['start-year'], undefined);
  assert.equal('input' in next && 'output' in next, true);
});

test('设置校验拒绝空标题、危险链接、非法日期与封面协议', () => {
  assert.throws(() => applyGallerySettings(sampleConfig(), validForm({ title: '  ' })), /站点标题不能为空/);
  assert.throws(() => applyGallerySettings(sampleConfig(), validForm({ footer: '' })), /页脚名称不能为空/);
  for (const link of ['javascript:alert(1)', 'data:text/html,x', 'https://user:pass@example.com', 'not a url']) {
    assert.throws(() => applyGallerySettings(sampleConfig(), validForm({ footerLink: link })), Error, link);
  }
  for (const link of ['#', '/gallery', 'https://example.com/a?x=1#y', 'http://example.com', 'mailto:a@b.com']) {
    assert.doesNotThrow(() => applyGallerySettings(sampleConfig(), validForm({ footerLink: link })), link);
  }
  for (const date of ['2020-02-30', '2020-13-01', '2020/02/30', '20-1-1', 'abc', '2020-10-01T00:00']) {
    assert.throws(() => validateStartDate(date), Error, date);
  }
  for (const date of ['', '2020', '2020-02-29', '2020/12/31', '2020.1.2']) assert.doesNotThrow(() => validateStartDate(date), date);
  for (const year of ['abc', '12345', '0000', '-1']) assert.throws(() => validateStartYear(year), Error, year);
  assert.equal(validateStartYear('2025'), '2025');
  for (const cover of ['javascript:alert(1)', 'data:image/png;base64,xxx', 'vbscript:x']) assert.throws(() => validateCover(cover), Error, cover);
  for (const cover of ['', 'https://example.com/a b.jpg', './A/cover.png', '/A/cover.png', '//cdn.example.com/x.jpg']) assert.doesNotThrow(() => validateCover(cover), cover);
  assert.equal(validateStartDate(''), '');
  assert.equal(validateStartYear(''), '');
});

test('序列化输出为可重新读取的格式化 JSON 并以换行结尾', () => {
  const next = applyGallerySettings(sampleConfig(), validForm());
  const text = serializeGalleryConfig(next);
  assert.equal(text.endsWith('\n'), true);
  assert.deepEqual(JSON.parse(text), next);
  assert.match(text, /\n  "title": "Wen Gallery"/);
  assert.deepEqual(formFromConfig(JSON.parse(text)).title, 'Wen Gallery');
});

test('相册手动排序：album-order 规范化、旧方案字段清理、读取与保存', () => {
  assert.deepEqual(validateAlbumOrder(['  Video  ', 'Animation', 'Video', '03-精选']), ['Video', 'Animation', '03-精选']);
  assert.deepEqual(validateAlbumOrder(undefined), []);
  for (const bad of ['Video', ['../secret'], ['a/b'], ['.hidden'], [123], [''], Array.from({ length: 501 }, (_, i) => `A${i}`)]) {
    assert.throws(() => validateAlbumOrder(bad), /手动相册顺序/, String(bad).slice(0, 30));
  }
  // 读取：保留手动顺序；旧的 album-sort 方案字段不再进入表单
  const loaded = formFromConfig({ title: 'T', 'album-sort': 'name-asc', 'album-order': ['Video', 'Animation', 'Video'] });
  assert.equal('albumSort' in loaded, false);
  assert.deepEqual(loaded.albumOrder, ['Video', 'Animation']);
  assert.deepEqual(formFromConfig({ 'album-order': ['../bad'] }).albumOrder, []);
  // 保存：只写 album-order，旧 album-sort 清理
  const original = { ...sampleConfig(), 'album-sort': 'default' };
  const saved = applyGallerySettings(original, validForm({ albumOrder: [' Video ', 'Animation', 'Video'] }));
  assert.deepEqual(saved['album-order'], ['Video', 'Animation']);
  assert.equal('album-sort' in saved, false);
  assert.equal('album-order' in applyGallerySettings(original, validForm({ albumOrder: [] })), false);
  assert.throws(() => applyGallerySettings(original, validForm({ albumOrder: ['bad/name'] })), /无效相册名/);
  // 纯修改其他设置时，保留已有手动顺序
  const untouched = applyGallerySettings({ ...original, 'album-order': ['B', 'A'] }, validForm());
  assert.deepEqual(untouched['album-order'], ['B', 'A']);
  assert.equal('album-sort' in untouched, false);
});

test('重命名迁移配置：相册键、封面引用（原始/编码路径）、手动排序、媒体文件引用', () => {
  assert.equal(replacePathReference('./Animation/a.png', 'Animation', '精选 动画'), './精选 动画/a.png');
  const original = {
    title: 'T', 'album-order': ['Animation', 'Avatar', 'Animation'],
    galleries: {
      Animation: { cover: './Animation/cover.jpg', note: 'keep' },
      Avatar: { cover: 'https://image.gw124.com/Vertical%20Background/e95e.jpg' },
      Other: { cover: 'https://image.gw124.com/Animation/cover.jpg' },
      Similar: { cover: './Animation2/cover.jpg' },
    },
  };
  const renamed = migrateRenamedPaths(original, 'Animation', '精选 动画');
  assert.deepEqual(renamed['album-order'], ['精选 动画', 'Avatar']);
  assert.deepEqual(renamed.galleries['精选 动画'], { cover: './精选 动画/cover.jpg', note: 'keep' });
  assert.equal('Animation' in renamed.galleries, false);
  assert.equal(renamed.galleries.Other.cover, 'https://image.gw124.com/精选 动画/cover.jpg');
  assert.equal(renamed.galleries.Similar.cover, './Animation2/cover.jpg');
  assert.equal(renamed.galleries.Avatar.cover, 'https://image.gw124.com/Vertical%20Background/e95e.jpg');
  // percent-encoded URL 中的旧相册路径也同步迁移
  const encoded = migrateRenamedPaths(original, 'Vertical Background', '我的 壁纸');
  assert.equal(encoded.galleries.Avatar.cover, `https://image.gw124.com/${encodeURIComponent('我的 壁纸')}/e95e.jpg`);
  // 重命名单个媒体文件：只更新引用该完整路径的封面，其余字段保持
  const media = migrateRenamedPaths({
    'album-order': ['A', 'B'],
    galleries: { A: { cover: './A/old.png' }, B: { cover: 'https://cdn.example.com/A/old.png?x=1' }, C: { cover: './A/old.png.bak' } },
  }, 'A/old.png', 'A/new.png');
  assert.equal(media.galleries.A.cover, './A/new.png');
  assert.equal(media.galleries.B.cover, 'https://cdn.example.com/A/new.png?x=1');
  assert.equal(media.galleries.C.cover, './A/old.png.bak');
  assert.deepEqual(media['album-order'], ['A', 'B']);
  // 原对象不被修改
  assert.equal(original.galleries.Animation.cover, './Animation/cover.jpg');
  assert.deepEqual(original['album-order'], ['Animation', 'Avatar', 'Animation']);
});

test('网页标签图标：默认内置 SVG、http(s)/相对链接可保存、危险协议与非法字符拒绝', () => {
  assert.equal(DEFAULT_FAVICON, './assets/favicon.svg');
  assert.equal(formFromConfig(sampleConfig()).favicon, DEFAULT_FAVICON);
  assert.equal(formFromConfig({ favicon: '  https://cdn.example.com/my-icon.png?v=1  ' }).favicon, 'https://cdn.example.com/my-icon.png?v=1');
  assert.equal(formFromConfig({ favicon: '   ' }).favicon, DEFAULT_FAVICON);
  assert.equal(formFromConfig({ favicon: 123 }).favicon, DEFAULT_FAVICON);
  for (const good of ['https://cdn.example.com/favicon.ico', 'http://localhost:8080/icon.png', '//cdn.example.com/icon.svg', './assets/custom.ico', 'assets/icon.png', '/favicon.ico']) {
    assert.equal(validateFavicon(` ${good} `), good);
  }
  assert.equal(validateFavicon(''), '');
  for (const bad of ['javascript:alert(1)', 'data:image/svg+xml,<svg/>', 'ftp://example.com/a.ico', 'https://', 'https://user:pass@example.com/a.ico', 'https://example.com/a b.ico', 'https://example.com/a"b.ico', './assets/a.svg\nb.ico', './a\\b.ico', './a`b.ico', '<svg>']) {
    assert.throws(() => validateFavicon(bad), /网页标签图标/, bad);
  }
  const original = { ...sampleConfig(), favicon: 'https://old.example.com/old.ico' };
  const changed = applyGallerySettings(original, validForm({ favicon: ' https://cdn.example.com/new.png?x=1 ' }));
  assert.equal(changed.favicon, 'https://cdn.example.com/new.png?x=1');
  assert.equal('favicon' in applyGallerySettings(original, validForm({ favicon: '   ' })), false);
  assert.equal(applyGallerySettings(original, validForm()).favicon, 'https://old.example.com/old.ico');
  assert.throws(() => applyGallerySettings(original, validForm({ favicon: 'javascript:alert(1)' })), /网页标签图标/);
});
