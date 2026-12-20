/**
 * Gallery 在线字体设置（参考 HomePage src/services/fontSettings.ts）。
 *
 * 每个区域一对字体：fontA 中文/主字体优先，fontB 英文/数字优先放在栈首。
 * 支持：内置 Google Fonts 预设名、完整 Google Fonts CSS 链接、.ttf/.woff/.woff2/.otf 直链、
 * 或已安装的自定义字体名。useDedicated=true 时改用旧版 title-font/global-font/footer-font 专用字体。
 *
 * 配置存于 albums/config.json 的 fonts：
 *   { header:{fontA,fontB,useDedicated}, cards:{...}, global:{...}, footer:{...} }
 * 旧配置没有 fonts 时四个区域都用专用字体，保持 Gallery 原本的 brand 外观。
 */

export const CN_FONT_PRESETS = Object.freeze([
  Object.freeze({ label: '思源黑体可变（Noto Sans SC，推荐）', value: 'Noto Sans SC' }),
  Object.freeze({ label: '站酷庆科黄油体（ZCOOL QingKe HuangYou）', value: 'ZCOOL QingKe HuangYou' }),
  Object.freeze({ label: '马善政楷体（Ma Shan Zheng）', value: 'Ma Shan Zheng' }),
  Object.freeze({ label: '霞鹜文楷（LXGW WenKai TC）', value: 'LXGW WenKai TC' }),
  Object.freeze({ label: '系统默认中文字体', value: '' }),
]);

export const EN_FONT_PRESETS = Object.freeze([
  Object.freeze({ label: 'Orbitron（科幻几何，推荐）', value: 'Orbitron' }),
  Object.freeze({ label: 'Inter（现代极简）', value: 'Inter' }),
  Object.freeze({ label: 'Roboto（通用耐看）', value: 'Roboto' }),
  Object.freeze({ label: 'JetBrains Mono（等宽科技）', value: 'JetBrains Mono' }),
  Object.freeze({ label: 'Montserrat（时尚几何）', value: 'Montserrat' }),
  Object.freeze({ label: 'Poppins（圆润清爽）', value: 'Poppins' }),
  Object.freeze({ label: '跟随中文字体 / 系统默认', value: '' }),
]);

export const GOOGLE_FONT_URLS = Object.freeze({
  'Noto Sans SC': 'https://fonts.googleapis.com/css2?family=Noto+Sans+SC:wght@100..900&display=swap',
  'ZCOOL QingKe HuangYou': 'https://fonts.googleapis.com/css2?family=ZCOOL+QingKe+HuangYou&display=swap',
  'Ma Shan Zheng': 'https://fonts.googleapis.com/css2?family=Ma+Shan+Zheng&display=swap',
  'LXGW WenKai TC': 'https://fonts.googleapis.com/css2?family=LXGW+WenKai+TC:wght@300;400;700&display=swap',
  Orbitron: 'https://fonts.googleapis.com/css2?family=Orbitron:wght@400..900&display=swap',
  Inter: 'https://fonts.googleapis.com/css2?family=Inter:wght@300..800&display=swap',
  Roboto: 'https://fonts.googleapis.com/css2?family=Roboto:wght@300;400;500;700&display=swap',
  'JetBrains Mono': 'https://fonts.googleapis.com/css2?family=JetBrains+Mono:wght@400;500;700&display=swap',
  Montserrat: 'https://fonts.googleapis.com/css2?family=Montserrat:wght@300..800&display=swap',
  Poppins: 'https://fonts.googleapis.com/css2?family=Poppins:wght@300;400;500;600;700&display=swap',
});

export const FONT_REGION_KEYS = Object.freeze(['header', 'cards', 'global', 'footer']);
export const SYSTEM_FALLBACK = Object.freeze([
  '"PingFang SC"', '"Hiragino Sans GB"', '"Microsoft YaHei"', 'system-ui', '-apple-system', 'BlinkMacSystemFont', 'sans-serif',
]);
export const SYSTEM_FONT_STACK = "-apple-system, BlinkMacSystemFont, 'Segoe UI', 'Roboto', 'Helvetica Neue', Arial, sans-serif";
export const BRAND_FONT_STACK = "'Brand', -apple-system, BlinkMacSystemFont, sans-serif";

export class FontValidationError extends Error {
  constructor(issues) {
    super(issues.join('；'));
    this.name = 'FontValidationError';
    this.issues = issues;
  }
}

/** Gallery 没有 HomePage 的左上角品牌栏/副标题，对应四个实际区域；默认全部用专用字体保持旧外观。 */
export function defaultSiteFonts() {
  const region = () => ({ fontA: 'Noto Sans SC', fontB: 'Orbitron', useDedicated: true });
  return { header: region(), cards: region(), global: region(), footer: region() };
}

export function cloneFontRegion(value) {
  return { fontA: value.fontA, fontB: value.fontB, useDedicated: value.useDedicated };
}

export function cloneSiteFonts(value) {
  return Object.fromEntries(FONT_REGION_KEYS.map((key) => [key, cloneFontRegion(value[key])]));
}

export function findPresetName(value) {
  const lower = String(value || '').toLowerCase();
  return Object.keys(GOOGLE_FONT_URLS).find((name) => name.toLowerCase() === lower) || null;
}

/** 下拉框快速选择：不在预设中显示 __custom__，保留自定义输入。 */
export function matchFontPreset(value, presets) {
  const val = String(value || '').trim().toLowerCase();
  const matched = presets.find((preset) => preset.value.toLowerCase() === val);
  return matched ? matched.value : '__custom__';
}

function hasUnsafeUrlChars(value) {
  return /[\s<>"'`\\]/.test(value);
}

export function isGoogleCssUrl(value) {
  if (typeof value !== 'string' || !value.includes('fonts.googleapis.com/css')) return false;
  if (hasUnsafeUrlChars(value) || value.length > 500) return false;
  try {
    const url = new URL(value);
    return (url.protocol === 'https:' || url.protocol === 'http:') && url.hostname === 'fonts.googleapis.com' && url.pathname.startsWith('/css');
  } catch { return false; }
}

export function isFontFileUrl(value) {
  if (typeof value !== 'string' || !/^https?:\/\/.+/i.test(value) || hasUnsafeUrlChars(value) || value.length > 500) return false;
  try {
    const url = new URL(value);
    return (url.protocol === 'https:' || url.protocol === 'http:') && url.hostname !== '' && /\.(ttf|woff2?|otf)$/i.test(url.pathname);
  } catch { return false; }
}

function normalizeFontValue(raw, label, issues) {
  if (typeof raw !== 'string') { issues.push(`${label}：必须是文本`); return ''; }
  const value = raw.trim();
  if (!value) return '';
  if (value.length > 500) { issues.push(`${label}：字体名或链接过长`); return ''; }
  const preset = findPresetName(value);
  if (preset) return preset;
  if (isGoogleCssUrl(value)) return value;
  if (/^https?:\/\//i.test(value)) {
    if (isFontFileUrl(value)) return value;
    issues.push(`${label}：字体链接只支持 Google Fonts CSS 或 .ttf/.woff/.woff2/.otf 字体文件直链`);
    return '';
  }
  // 自定义已安装字体名：不允许引号/分号/大括号/斜杠等破坏 CSS font-family 的字符
  if (/^[A-Za-z0-9\u3400-\u9fff _.\-]+$/.test(value)) return value;
  issues.push(`${label}：自定义字体名包含不支持的字符`);
  return '';
}

function normalizeRegion(raw, label, issues) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    issues.push(`${label}：字体配置格式无效`);
    return { fontA: '', fontB: '', useDedicated: true };
  }
  let useDedicated = true;
  if (typeof raw.useDedicated !== 'undefined') {
    if (typeof raw.useDedicated === 'boolean') useDedicated = raw.useDedicated;
    else issues.push(`${label}：专用字体开关必须是布尔值`);
  }
  return {
    fontA: normalizeFontValue(raw.fontA, `${label}中文/主字体`, issues),
    fontB: normalizeFontValue(raw.fontB, `${label}英文数字字体`, issues),
    useDedicated,
  };
}

const REGION_LABELS = { header: '网站主标题字体', cards: '相册卡片字体', global: '全局正文字体', footer: '页脚字体' };

/** 校验并规范化四个区域；任何非法值（含 CSS 注入字符）整体拒绝。 */
export function validateSiteFonts(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new FontValidationError(['字体设置格式无效']);
  const issues = [];
  const normalized = {};
  for (const region of FONT_REGION_KEYS) normalized[region] = normalizeRegion(input[region], REGION_LABELS[region], issues);
  if (issues.length) throw new FontValidationError(issues);
  return normalized;
}

/** 读取 config.fonts；缺失/非法时回退默认（全部专用字体，保持旧外观）。 */
export function siteFontsFromConfig(config) {
  const raw = config && typeof config === 'object' && !Array.isArray(config) ? config.fonts : undefined;
  if (raw === undefined || raw === null) return defaultSiteFonts();
  try { return validateSiteFonts(raw); } catch { return defaultSiteFonts(); }
}

/** 旧版 title-font/global-font/footer-font 专用字体值 → CSS font-family（与 build_gallery.py 一致）。 */
export function legacyFontStack(value) {
  const text = typeof value === 'string' ? value.trim() : '';
  if (!text) return SYSTEM_FONT_STACK;
  if (text === 'brand') return BRAND_FONT_STACK;
  return text;
}

function hashString(value) {
  let hash = 2166136261;
  for (let i = 0; i < value.length; i++) { hash ^= value.charCodeAt(i); hash = Math.imul(hash, 16777619); }
  return (hash >>> 0).toString(36);
}

/** Google Fonts CSS 取 family 名；字体文件直链生成稳定 region-font-type-hash 名（同 HomePage）。 */
export function getRuntimeFontName(fontPath, region, type) {
  const value = String(fontPath || '').trim();
  if (!value) return '';
  const preset = findPresetName(value);
  if (preset) return preset;
  if (isGoogleCssUrl(value)) {
    const match = value.match(/family=([^:&]+)/);
    if (match && match[1]) {
      try { return decodeURIComponent(match[1]).replace(/\+/g, ' '); } catch { return match[1].replace(/\+/g, ' '); }
    }
  }
  if (/^https?:\/\//i.test(value)) return `${region}-font-${type}-${hashString(value)}`;
  return value;
}

function quoteFontName(name) {
  return `"${String(name).replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`;
}

/** 英文/数字字体置前，其次中文/主字体，最后系统中文字体回退。 */
export function buildFontFamilyStack(fontA, fontB, region) {
  const families = [];
  const nameB = getRuntimeFontName(fontB, region, 'b');
  const nameA = getRuntimeFontName(fontA, region, 'a');
  if (nameB) families.push(quoteFontName(nameB));
  if (nameA) families.push(quoteFontName(nameA));
  families.push(...SYSTEM_FALLBACK);
  return families.join(', ');
}

/* ------------------------------ 仅用于后台“即时预览”的浏览器加载 ------------------------------ */

const fontFaceLoads = new Map();

function addPreviewStylesheet(href, key, doc) {
  if (!href || Array.from(doc.querySelectorAll('link[data-gallery-font]')).some((link) => (link.dataset.galleryFont || '').split('|').includes(key))) return;
  const link = doc.createElement('link');
  link.rel = 'stylesheet'; link.href = href; link.dataset.galleryFont = key;
  doc.head.appendChild(link);
}

/** 仅后台预览：加载预设/Google CSS/字体文件直链；已安装字体名直接参与 font-family。 */
export function ensurePreviewFontLoaded(fontPath, region, type, doc = typeof document !== 'undefined' ? document : null) {
  if (!doc) return;
  const value = String(fontPath || '').trim();
  if (!value) return;
  const preset = findPresetName(value);
  if (preset) { addPreviewStylesheet(GOOGLE_FONT_URLS[preset], preset, doc); return; }
  if (isGoogleCssUrl(value)) { addPreviewStylesheet(value, `url:${value}`, doc); return; }
  if (isFontFileUrl(value)) {
    const family = getRuntimeFontName(value, region, type);
    if (!family || fontFaceLoads.has(family)) return;
    const task = (async () => {
      try {
        const face = new FontFace(family, `url("${value.replace(/"/g, '%22')}")`);
        await face.load();
        doc.fonts.add(face);
      } catch (error) { console.warn(`[fonts] 字体文件预览加载失败：${family}`, error); }
    })();
    fontFaceLoads.set(family, task);
  }
}
