import test from 'node:test';
import assert from 'node:assert/strict';
import {
  CN_FONT_PRESETS,
  EN_FONT_PRESETS,
  GOOGLE_FONT_URLS,
  FONT_REGION_KEYS,
  SYSTEM_FALLBACK,
  FontValidationError,
  defaultSiteFonts,
  cloneSiteFonts,
  findPresetName,
  matchFontPreset,
  isGoogleCssUrl,
  isFontFileUrl,
  validateSiteFonts,
  siteFontsFromConfig,
  getRuntimeFontName,
  buildFontFamilyStack,
  ensurePreviewFontLoaded,
} from '../../admin/lib/font-settings.mjs';
import { applyGallerySettings, formFromConfig } from '../../admin/lib/settings.mjs';

function fontsWith(overrides = {}) {
  const base = {
    header: { fontA: 'Noto Sans SC', fontB: 'Orbitron' },
    cards: { fontA: 'Noto Sans SC', fontB: 'Orbitron' },
    global: { fontA: 'Noto Sans SC', fontB: 'Orbitron' },
    footer: { fontA: 'Noto Sans SC', fontB: 'Orbitron' },
  };
  for (const [k, v] of Object.entries(overrides)) base[k] = { ...base[k], ...v };
  return base;
}

test('字体预设与 HomePage 一致：5 个中文、7 个英文数字，默认四区域全部使用新版在线字体', () => {
  assert.deepEqual(CN_FONT_PRESETS.map((x) => x.value), ['Noto Sans SC', 'ZCOOL QingKe HuangYou', 'Ma Shan Zheng', 'LXGW WenKai TC', '']);
  assert.deepEqual(EN_FONT_PRESETS.map((x) => x.value), ['Orbitron', 'Inter', 'Roboto', 'JetBrains Mono', 'Montserrat', 'Poppins', '']);
  assert.equal(Object.keys(GOOGLE_FONT_URLS).length, 10);
  for (const url of Object.values(GOOGLE_FONT_URLS)) { assert.match(url, /^https:\/\/fonts\.googleapis\.com\/css2\?family=/); assert.equal(isGoogleCssUrl(url), true); }
  assert.deepEqual([...FONT_REGION_KEYS], ['header', 'cards', 'global', 'footer']);
  const a = defaultSiteFonts(); const b = defaultSiteFonts();
  for (const key of FONT_REGION_KEYS) {
    assert.deepEqual(a[key], { fontA: 'Noto Sans SC', fontB: 'Orbitron' });
    assert.notEqual(a[key], b[key]);
  }
  a.header.fontA = 'X'; assert.equal(b.header.fontA, 'Noto Sans SC');
  const clone = cloneSiteFonts(b); clone.cards.fontB = 'Y'; assert.equal(b.cards.fontB, 'Orbitron');
  assert.equal(matchFontPreset('orbitron', EN_FONT_PRESETS), 'Orbitron');
  assert.equal(matchFontPreset('noto sans sc', CN_FONT_PRESETS), 'Noto Sans SC');
  assert.equal(matchFontPreset('Georgia', EN_FONT_PRESETS), '__custom__');
  assert.equal(matchFontPreset('', CN_FONT_PRESETS), '');
  assert.equal(findPresetName('pOppIns'), 'Poppins');
  assert.equal(findPresetName('Georgia'), null);
});

test('字体取值识别：预设规范化、Google CSS、字体文件直链与安全自定义名', () => {
  assert.equal(isGoogleCssUrl('https://fonts.googleapis.com/css2?family=Roboto&display=swap'), true);
  assert.equal(isGoogleCssUrl('http://fonts.googleapis.com/css?family=Roboto'), true);
  assert.equal(isGoogleCssUrl('https://fonts.googleapis.com/css2?family=Roboto" onload="x'), false);
  assert.equal(isGoogleCssUrl('https://evil.example/fonts.googleapis.com/css2'), false);
  assert.equal(isGoogleCssUrl('https://fonts.googleapis.com/other'), false);
  assert.equal(isGoogleCssUrl(''), false);
  for (const good of ['https://cdn.example.com/a.ttf', 'https://cdn.example.com/a.woff', 'https://cdn.example.com/a.woff2?token=1', 'http://cdn.example.com/a.otf']) assert.equal(isFontFileUrl(good), true, good);
  for (const bad of ['https://cdn.example.com/a.css', 'https://cdn.example.com/a.ttf?x="', 'javascript:x.ttf', 'https://cdn.example.com/a.eot', '/local/a.ttf', 'https://cdn.example.com/a.ttf x']) assert.equal(isFontFileUrl(bad), false, bad);
  const result = validateSiteFonts(fontsWith({
    header: { fontA: 'noto sans sc', fontB: 'ORBITRON' },
    cards: { fontA: '微软雅黑', fontB: 'Georgia' },
    global: { fontA: 'https://fonts.googleapis.com/css2?family=LXGW+WenKai+TC&display=swap', fontB: 'https://cdn.example.com/fonts/mono.woff2?v=2' },
    footer: { fontA: '', fontB: ' ' },
  }));
  assert.equal(result.header.fontA, 'Noto Sans SC');
  assert.equal(result.header.fontB, 'Orbitron');
  assert.equal(result.cards.fontA, '微软雅黑');
  assert.equal(result.global.fontB, 'https://cdn.example.com/fonts/mono.woff2?v=2');
  assert.equal(result.footer.fontA, '');
  assert.equal(result.footer.fontB, '');
  for (const key of FONT_REGION_KEYS) assert.deepEqual(Object.keys(result[key]), ['fontA', 'fontB']);
});

test('非法字体值整体拒绝：CSS 注入、危险链接、超长、错误类型；旧开关字段被忽略', () => {
  assert.throws(() => validateSiteFonts(null), FontValidationError);
  assert.throws(() => validateSiteFonts([]), FontValidationError);
  assert.throws(() => validateSiteFonts({}), /字体配置格式无效/);
  // 旧 useDedicated 字段不再有控制作用，也不会写出到新配置
  const oldSwitch = validateSiteFonts(fontsWith({ header: { fontA: 'Inter', fontB: 'Inter', useDedicated: true }, footer: { useDedicated: 'garbage' } }));
  assert.deepEqual(oldSwitch.header, { fontA: 'Inter', fontB: 'Inter' });
  assert.deepEqual(oldSwitch.footer, { fontA: 'Noto Sans SC', fontB: 'Orbitron' });
  assert.throws(() => validateSiteFonts(fontsWith({ cards: { fontA: 123 } })), /必须是文本/);
  for (const bad of ['Arial; } body { display:none', 'Arial</style>', 'x: url(evil)', 'foo/bar', '字"体', "O'Reilly"]) {
    assert.throws(() => validateSiteFonts(fontsWith({ global: { fontA: bad } })), /不支持的字符/, bad);
  }
  for (const bad of ['javascript:alert(1).ttf', 'data:font/ttf;base64,AAA', 'https://evil.example/font.css', 'https://fonts.googleapis.com/css2?family=X"', 'https://cdn.example.com/a.ttf?x=<']) {
    assert.throws(() => validateSiteFonts(fontsWith({ footer: { fontB: bad } })), /字体链接只支持|不支持的字符|必须是文本/, bad);
  }
  assert.throws(() => validateSiteFonts(fontsWith({ header: { fontA: 'x'.repeat(501) } })), /过长/);
  try {
    validateSiteFonts(fontsWith({ header: { fontA: 'bad;' }, footer: { fontB: 'javascript:x.ttf' } }));
    assert.fail('should throw');
  } catch (error) {
    assert.ok(error instanceof FontValidationError);
    const all = error.issues.join('|');
    assert.match(all, /网站主标题字体中文\/主字体/);
    assert.match(all, /页脚字体英文数字字体/);
  }
});

test('字体栈：英文数字置前、中文回退、系统回退，Google CSS 取 family、直链生成稳定名称', () => {
  const stack = buildFontFamilyStack('Noto Sans SC', 'Orbitron', 'header');
  assert.ok(stack.startsWith('"Orbitron", "Noto Sans SC", "PingFang SC"'));
  assert.ok(SYSTEM_FALLBACK.every((part) => stack.includes(part)));
  assert.equal(stack.includes('system-ui'), true);
  const cssUrl = 'https://fonts.googleapis.com/css2?family=LXGW+WenKai+TC:wght@300&display=swap';
  assert.equal(getRuntimeFontName(cssUrl, 'global', 'a'), 'LXGW WenKai TC');
  assert.equal(getRuntimeFontName('inter', 'global', 'b'), 'Inter');
  const file = 'https://cdn.example.com/fonts/Mono.woff2?v=2';
  const nameA = getRuntimeFontName(file, 'global', 'a'); const nameB = getRuntimeFontName(file, 'global', 'b');
  assert.match(nameA, /^global-font-a-[0-9a-z]+$/);
  assert.match(nameB, /^global-font-b-[0-9a-z]+$/);
  assert.notEqual(nameA, nameB);
  assert.equal(getRuntimeFontName(file, 'global', 'a'), nameA);
  assert.equal(getRuntimeFontName('Georgia', 'cards', 'b'), 'Georgia');
  assert.equal(getRuntimeFontName('', 'cards', 'b'), '');
  const fileStack = buildFontFamilyStack(file, 'Orbitron', 'footer');
  assert.ok(fileStack.includes(`"footer-font-a-`));
  assert.ok(fileStack.indexOf('"Orbitron"') < fileStack.indexOf('"footer-font-a-'));
  assert.equal(buildFontFamilyStack('', '', 'cards'), SYSTEM_FALLBACK.join(', '));
  assert.equal(ensurePreviewFontLoaded('Orbitron', 'header', 'b'), undefined);
});

test('config.fonts 读取/保存：缺失默认新版在线字体、旧字段忽略并清理、非法值拒绝', () => {
  assert.deepEqual(siteFontsFromConfig({}), defaultSiteFonts());
  assert.deepEqual(siteFontsFromConfig({ 'title-font': 'brand', fonts: { header: { fontA: 'x', fontB: 'y', useDedicated: 'bad' } } }), defaultSiteFonts());
  const valid = fontsWith({ header: { fontA: 'Inter', fontB: 'Inter' } });
  const original = { input: './', output: './dist', title: 'T', footer: 'F', 'footer-link': 'https://e.test', 'title-font': 'brand', 'footer-font': 'brand', 'global-font': 'brand', fonts: valid };
  const form = formFromConfig(original);
  assert.deepEqual(form.fonts, validateSiteFonts(valid));
  assert.equal('titleFont' in form, false);
  const base = { title: 'T', footer: 'F', footerLink: 'https://e.test', startDate: '', startYear: '', covers: {} };
  // 未提交 fonts 时保留原有 fonts；提交时只写 fontA/fontB，清理全部旧字段
  assert.deepEqual(applyGallerySettings(original, base).fonts, valid);
  const nextFonts = fontsWith({ global: { fontA: '幼圆', fontB: 'Georgia' }, footer: { fontA: 'LXGW WenKai TC', fontB: 'JetBrains Mono' } });
  const next = applyGallerySettings(original, { ...base, fonts: nextFonts });
  assert.deepEqual(next.fonts.global, { fontA: '幼圆', fontB: 'Georgia' });
  assert.deepEqual(next.fonts.footer, { fontA: 'LXGW WenKai TC', fontB: 'JetBrains Mono' });
  assert.equal('title-font' in next, false); assert.equal('global-font' in next, false); assert.equal('footer-font' in next, false);
  assert.throws(() => applyGallerySettings(original, { ...base, fonts: fontsWith({ header: { fontA: 'Arial; color:red' } }) }), FontValidationError);
});
