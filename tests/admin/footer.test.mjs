import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {
  DEFAULT_FOOTER_LINKS,
  MAX_FOOTER_LINKS,
  FooterValidationError,
  defaultFooterSocial,
  cloneFooterLinks,
  createFooterLink,
  isAllowedFooterUrl,
  validateFooterSocial,
  footerSocialFromConfig,
  visibleFooterLinks,
  searchFooterIcons,
} from '../../admin/lib/footer-settings.mjs';
import { applyGallerySettings, formFromConfig } from '../../admin/lib/settings.mjs';

const iconData = JSON.parse(fs.readFileSync(new URL('../../assets/icons/footer-icons.json', import.meta.url), 'utf8'));

test('默认 Footer 第二行链接与 HomePage 内置社交链接一致', () => {
  assert.deepEqual(DEFAULT_FOOTER_LINKS.map((x) => [x.name, x.icon, x.url]), [
    ['Github', 'Github', 'https://github.com/GWen124'],
    ['Blog', 'Blog', 'https://blog.gw124.com/'],
    ['Email', 'Envelope', 'mailto:admin@gw124.com'],
    ['Telegram', 'Telegram', 'https://t.me/WenGe124_Bot'],
  ]);
  assert.equal(DEFAULT_FOOTER_LINKS.every((x) => x.enabled === true), true);
  const a = defaultFooterSocial();
  const b = defaultFooterSocial();
  a.links[0].name = 'changed';
  assert.equal(b.links[0].name, 'Github');
  assert.notEqual(a.links, b.links);
  assert.deepEqual(createFooterLink(), { name: '', url: 'https://', icon: 'Link', enabled: true });
  assert.equal(Object.isFrozen(DEFAULT_FOOTER_LINKS[0]), true);
  assert.deepEqual(cloneFooterLinks([{ name: 'X', url: 'https://x.test', icon: 'Link', enabled: false }]), [{ name: 'X', url: 'https://x.test', icon: 'Link', enabled: false }]);
});

test('Footer URL 只允许 http(s) 和 mailto，不允许凭据或脚本协议', () => {
  for (const good of ['https://github.com/GWen124', 'http://example.com/a?b=1', 'mailto:admin@gw124.com', 'https://例子.测试/路径']) {
    assert.equal(isAllowedFooterUrl(good), true, good);
  }
  for (const bad of ['', '   ', 'javascript:alert(1)', 'data:text/html,x', 'ftp://example.com/x', 'https://user:pass@example.com', 'http://', 'mailto:', '/relative', '#', 'not a url', 'https://example.com/' + 'a'.repeat(2050)]) {
    assert.equal(isAllowedFooterUrl(bad), false, bad.slice(0, 80));
  }
});

test('校验并规范化 Footer 第二行设置，支持显示/隐藏与默认 enabled', () => {
  const input = {
    secondLineEnabled: false,
    links: [
      { name: '  Github  ', url: ' https://github.com/GWen124 ', icon: ' Github ', enabled: true },
      { name: 'Email', url: 'mailto:admin@gw124.com', icon: 'Envelope', enabled: false },
      { name: 'NoFlag', url: 'https://example.com', icon: 'Link' },
    ],
  };
  const result = validateFooterSocial(input);
  assert.deepEqual(result, {
    secondLineEnabled: false,
    links: [
      { name: 'Github', url: 'https://github.com/GWen124', icon: 'Github', enabled: true },
      { name: 'Email', url: 'mailto:admin@gw124.com', icon: 'Envelope', enabled: false },
      { name: 'NoFlag', url: 'https://example.com', icon: 'Link', enabled: true },
    ],
  });
  assert.deepEqual(visibleFooterLinks(result).map((x) => x.name), ['Github', 'NoFlag']);
  assert.deepEqual(validateFooterSocial({ secondLineEnabled: true, links: [] }), { secondLineEnabled: true, links: [] });
});

test('Footer 校验整体拒绝非法开关/链接/字段并给出全部问题', () => {
  assert.throws(() => validateFooterSocial(null), FooterValidationError);
  assert.throws(() => validateFooterSocial({ secondLineEnabled: 'yes', links: [] }), /开关必须是布尔值/);
  assert.throws(() => validateFooterSocial({ secondLineEnabled: true, links: {} }), /链接列表必须是数组/);
  const tooMany = Array.from({ length: MAX_FOOTER_LINKS + 1 }, () => ({ name: 'X', url: 'https://example.com', icon: 'Link', enabled: true }));
  assert.throws(() => validateFooterSocial({ secondLineEnabled: true, links: tooMany }), /最多 50 个/);
  const bad = { secondLineEnabled: true, links: [
    { name: '', url: 'javascript:alert(1)', icon: 'x'.repeat(101), enabled: 'yes' },
    null,
    { name: 'x'.repeat(101), url: 'https://example.com', icon: 'y'.repeat(101), enabled: true },
  ] };
  try {
    validateFooterSocial(bad); assert.fail('should throw');
  } catch (error) {
    assert.ok(error instanceof FooterValidationError);
    const joined = error.issues.join('|');
    assert.match(joined, /名称不能为空/);
    assert.match(joined, /URL 只允许/);
    assert.match(joined, /图标名不能超过 100/);
    assert.match(joined, /显示开关必须是布尔值/);
    assert.match(joined, /第 2 个链接：格式无效/);
    assert.match(joined, /名称不能超过 100/);
    assert.match(joined, /第 3 个链接：图标名不能超过 100/);
  }
});

test('从 config 读取 footer-social：缺失/非法回退默认，合法值规范化', () => {
  const defaults = footerSocialFromConfig({});
  assert.deepEqual(defaults, defaultFooterSocial());
  assert.deepEqual(footerSocialFromConfig({ 'footer-social': { secondLineEnabled: false, links: [{ name: 'A', url: 'https://a.test', icon: 'Link', enabled: true }] } }), { secondLineEnabled: false, links: [{ name: 'A', url: 'https://a.test', icon: 'Link', enabled: true }] });
  assert.deepEqual(footerSocialFromConfig({ 'footer-social': { secondLineEnabled: true, links: [{ name: 'bad', url: 'javascript:1' }] } }), defaultFooterSocial());
  const form = formFromConfig({ title: 'T', footer: 'F', 'footer-link': 'https://e.test', 'footer-social': { secondLineEnabled: false, links: [] } });
  assert.deepEqual(form.footerSocial, { secondLineEnabled: false, links: [] });
});

test('保存设置会写入/保留 footer-social，并沿用整体校验', () => {
  const original = { input: './', output: './build_output', title: 'T', footer: 'F', 'footer-link': 'https://image.example', 'footer-social': { secondLineEnabled: true, links: [{ name: 'Old', url: 'https://old.test', icon: 'Link', enabled: true }] } };
  const base = { title: 'T', footer: 'F', footerLink: 'https://image.example', startDate: '', startYear: '', titleFont: '', footerFont: '', globalFont: '', covers: {} };
  // 未提供 footerSocial：保留原字段
  assert.deepEqual(applyGallerySettings(original, base)['footer-social'], original['footer-social']);
  const next = applyGallerySettings(original, { ...base, footerSocial: { secondLineEnabled: false, links: [{ name: ' New ', url: ' mailto:a@b.com ', icon: 'Envelope', enabled: false }] } });
  assert.deepEqual(next['footer-social'], { secondLineEnabled: false, links: [{ name: 'New', url: 'mailto:a@b.com', icon: 'Envelope', enabled: false }] });
  assert.throws(() => applyGallerySettings(original, { ...base, footerSocial: { secondLineEnabled: true, links: [{ name: 'X', url: 'javascript:alert(1)', icon: 'Link', enabled: true }] } }), FooterValidationError);
});

test('图标库包含 HomePage 同源 224 个图标、220 组中文别名，可搜索并可安全内联', () => {
  assert.equal(iconData.names.length, 224);
  assert.equal(Object.keys(iconData.icons).length, 224);
  assert.equal(Object.keys(iconData.aliases).length, 220);
  for (const required of ['Github', 'Blog', 'Envelope', 'Telegram', 'Link', 'SignInAlt', 'Cog', 'Rss', 'Weixin', 'Qq', 'Weibo', 'Music', 'Video', 'CloudRain']) {
    assert.ok(iconData.icons[required], required);
  }
  assert.ok(searchFooterIcons(iconData, 'github').includes('Github'));
  assert.ok(searchFooterIcons(iconData, '邮箱').includes('Envelope'));
  assert.ok(searchFooterIcons(iconData, '音乐').includes('Music'));
  assert.deepEqual(searchFooterIcons(iconData, 'definitely-no-such-icon-xyz'), []);
  for (const [name, entry] of Object.entries(iconData.icons)) {
    assert.match(entry.viewBox, /^0 0 \d+ \d+$/, name);
    assert.match(entry.body, /^<(path|circle|rect|polygon|g)[\s>]/, name);
    assert.doesNotMatch(entry.body, /<script|onload=|onerror=|javascript:|<foreignObject/i, name);
  }
});
