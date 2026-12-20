import test from 'node:test';
import assert from 'node:assert/strict';
import {
  formFromConfig,
  coverForAlbum,
  applyGallerySettings,
  serializeGalleryConfig,
  validateStartDate,
  validateStartYear,
  validateFont,
  validateCover,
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
    startDate: '2024-06-01', startYear: '', titleFont: 'brand', footerFont: 'brand', globalFont: 'brand',
    covers: { Animation: 'https://cdn.example.com/a.jpg' }, ...overrides,
  };
}

test('读取现有配置为表单并保留带空格的合法远程封面', () => {
  const form = formFromConfig(sampleConfig());
  assert.equal(form.title, 'Image Gallery');
  assert.equal(form.startDate, '2025-10-01');
  assert.equal(form.titleFont, 'brand');
  assert.equal(form.startYear, '');
  assert.equal(coverForAlbum(sampleConfig(), 'Animation'), 'https://image.gw124.com/Vertical Background/fd785455.jpeg');
  assert.equal(coverForAlbum(sampleConfig(), 'Missing'), '');
  assert.throws(() => formFromConfig([]), /顶层必须是对象/);
});

test('保存自定义设置：更新标题/页脚/日期/字体/封面，保留 input/output 与未知相册配置', () => {
  const original = sampleConfig();
  const next = applyGallerySettings(original, validForm({
    startYear: '2020', titleFont: 'brand', footerFont: '', globalFont: "'Segoe UI', Arial, sans-serif",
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
  assert.equal(next['title-font'], 'brand');
  assert.equal(next['footer-font'], '');
  assert.equal(next['global-font'], "'Segoe UI', Arial, sans-serif");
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

test('设置校验拒绝空标题、危险链接、注入字体、非法日期与封面协议', () => {
  assert.throws(() => applyGallerySettings(sampleConfig(), validForm({ title: '  ' })), /站点标题不能为空/);
  assert.throws(() => applyGallerySettings(sampleConfig(), validForm({ footer: '' })), /页脚名称不能为空/);
  for (const link of ['javascript:alert(1)', 'data:text/html,x', 'https://user:pass@example.com', 'not a url']) {
    assert.throws(() => applyGallerySettings(sampleConfig(), validForm({ footerLink: link })), Error, link);
  }
  for (const link of ['#', '/gallery', 'https://example.com/a?x=1#y', 'http://example.com', 'mailto:a@b.com']) {
    assert.doesNotThrow(() => applyGallerySettings(sampleConfig(), validForm({ footerLink: link })), link);
  }
  for (const font of ['Arial; } body { display:none', 'Arial</style>', 'x:url(javascript:1)', 'Arial\\0']) {
    assert.throws(() => validateFont(font), Error, font);
  }
  assert.equal(validateFont(''), '');
  assert.equal(validateFont('brand'), 'brand');
  assert.equal(validateFont("-apple-system, BlinkMacSystemFont, 'Segoe UI', 'Microsoft YaHei', sans-serif").startsWith('-apple'), true);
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
