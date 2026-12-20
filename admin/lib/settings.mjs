/**
 * Gallery 配置（config.json）的表单映射、校验与规范化。
 * 生成器 build_gallery.py 对应支持这些字段；后台不修改 input / output 等部署路径。
 * 字体全部使用新版在线设置 fonts；旧 title-font / footer-font / global-font 已废弃。
 */

import { footerSocialFromConfig, validateFooterSocial } from './footer-settings.mjs';
import { siteFontsFromConfig, validateSiteFonts } from './font-settings.mjs';

const CONTROL_RE = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/;

export const ALBUM_SORT_OPTIONS = Object.freeze([
  Object.freeze({ value: 'default', label: '默认 · 数字序号优先' }),
  Object.freeze({ value: 'name-asc', label: '名称 A → Z' }),
  Object.freeze({ value: 'name-desc', label: '名称 Z → A' }),
  Object.freeze({ value: 'count-desc', label: '媒体数量 多 → 少' }),
  Object.freeze({ value: 'count-asc', label: '媒体数量 少 → 多' }),
  Object.freeze({ value: 'custom', label: '自定义顺序（手动调整）' }),
]);
const ALBUM_SORT_VALUES = new Set(ALBUM_SORT_OPTIONS.map((item) => item.value));
export const DEFAULT_ALBUM_SORT = 'default';
const MAX_ALBUM_ORDER = 500;

/** 相册排序方案：只接受生成器与后台共同支持的固定枚举。 */
export function validateAlbumSort(value) {
  const mode = typeof value === 'string' ? value.trim() : '';
  if (!ALBUM_SORT_VALUES.has(mode)) throw new Error('相册排序方案无效，请从后台列表中选择');
  return mode;
}

/** 自定义顺序：使用相册文件夹名（即 config.json 的 galleries 键），去空白、去重并限制数量。 */
export function validateAlbumOrder(value) {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value)) throw new Error('自定义相册顺序必须是数组');
  if (value.length > MAX_ALBUM_ORDER) throw new Error(`自定义相册顺序最多 ${MAX_ALBUM_ORDER} 项`);
  const order = [];
  const seen = new Set();
  value.forEach((raw, index) => {
    if (typeof raw !== 'string') throw new Error(`自定义相册顺序第 ${index + 1} 项必须是文本`);
    const name = raw.trim();
    if (!name) throw new Error(`自定义相册顺序第 ${index + 1} 项不能为空`);
    if (name.length > 120 || name.includes('/') || name.includes('\\') || name.startsWith('.')) {
      throw new Error(`自定义相册顺序第 ${index + 1} 项包含无效相册名`);
    }
    if (!seen.has(name)) { seen.add(name); order.push(name); }
  });
  return order;
}

function isPlainObject(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function requireText(value, label, { required = false, max = 120 } = {}) {
  const text = typeof value === 'string' ? value.trim() : value == null ? '' : String(value).trim();
  if (CONTROL_RE.test(text)) throw new Error(`${label}包含非法控制字符`);
  if (required && !text) throw new Error(`${label}不能为空`);
  if (text.length > max) throw new Error(`${label}不能超过 ${max} 个字符`);
  return text;
}

function validateFooterLink(value) {
  const link = requireText(value, '页脚链接', { max: 2048 });
  if (!link || link === '#') return '#';
  if (link.startsWith('#') || link.startsWith('/')) return link;
  let parsed;
  try { parsed = new URL(link); } catch { throw new Error('页脚链接必须是完整的 https://、http://、mailto: 地址，或以 # / 开头'); }
  if (!['http:', 'https:', 'mailto:'].includes(parsed.protocol)) throw new Error('页脚链接只允许 http(s)、mailto、相对路径或 #');
  if ((parsed.protocol === 'http:' || parsed.protocol === 'https:') && (parsed.username || parsed.password)) {
    throw new Error('页脚链接不能包含账号密码');
  }
  return link;
}

function validDate(year, month, day) {
  if (year < 1 || year > 9999 || month < 1 || month > 12 || day < 1 || day > 31) return false;
  const dt = new Date(Date.UTC(year, month - 1, day));
  return dt.getUTCFullYear() === year && dt.getUTCMonth() === month - 1 && dt.getUTCDate() === day;
}

/** 支持 YYYY、YYYY-MM-DD、YYYY/MM/DD、YYYY.MM.DD；空字符串表示不设置。 */
export function validateStartDate(value) {
  const text = requireText(value, '版权起始日期', { max: 10 });
  if (!text) return '';
  if (/^\d{4}$/.test(text)) {
    const year = Number(text);
    if (!validDate(year, 1, 1)) throw new Error('版权起始年份无效');
    return text;
  }
  const match = text.match(/^(\d{4})([-\/.])(\d{1,2})\2(\d{1,2})$/);
  if (!match || !validDate(Number(match[1]), Number(match[3]), Number(match[4]))) {
    throw new Error('版权起始日期格式应为 YYYY-MM-DD、YYYY/MM/DD、YYYY.MM.DD 或 YYYY');
  }
  return text;
}

export function validateStartYear(value) {
  const text = requireText(value, '版权起始年份', { max: 4 });
  if (!text) return '';
  if (!/^\d{1,4}$/.test(text)) throw new Error('版权起始年份必须是 1-4 位数字');
  const year = Number(text);
  if (!validDate(year, 1, 1)) throw new Error('版权起始年份无效');
  return String(year);
}

/** 封面允许 http(s) 地址、// 协议相对地址、相对输出目录的本地路径；拒绝其它协议。 */
export function validateCover(value) {
  const text = requireText(value, '相册封面', { max: 2048 });
  if (!text) return '';
  if (/^https?:\/\//i.test(text) || text.startsWith('//')) {
    try { new URL(text.startsWith('//') ? `https:${text}` : text.replace(/ /g, '%20')); }
    catch { throw new Error(`相册封面地址无效：${text}`); }
    return text;
  }
  if (/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(text)) throw new Error('相册封面只允许 http(s) 地址或相对输出目录的本地路径');
  return text;
}

export function formFromConfig(config) {
  if (!isPlainObject(config)) throw new Error('config.json 顶层必须是对象');
  const galleries = isPlainObject(config.galleries) ? config.galleries : {};
  let albumSort = DEFAULT_ALBUM_SORT;
  try { albumSort = validateAlbumSort(config['album-sort'] ?? DEFAULT_ALBUM_SORT); } catch { /* 旧/非法配置回退默认 */ }
  let albumOrder = [];
  try { albumOrder = validateAlbumOrder(config['album-order'] ?? []); } catch { /* 旧/非法顺序忽略，使用全部相册 */ }
  return {
    title: typeof config.title === 'string' ? config.title : 'Image Gallery',
    footer: typeof config.footer === 'string' ? config.footer : 'Gallery',
    footerLink: typeof config['footer-link'] === 'string' ? config['footer-link'] : '#',
    startDate: config['start-date'] == null ? '' : String(config['start-date']),
    startYear: config['start-year'] == null ? '' : String(config['start-year']),
    albumSort,
    albumOrder,
    galleries: JSON.parse(JSON.stringify(galleries)),
    footerSocial: footerSocialFromConfig(config),
    fonts: siteFontsFromConfig(config),
  };
}

export function coverForAlbum(config, albumName) {
  const galleries = isPlainObject(config?.galleries) ? config.galleries : {};
  const entry = isPlainObject(galleries[albumName]) ? galleries[albumName] : null;
  return entry && typeof entry.cover === 'string' ? entry.cover : '';
}

/**
 * 把后台表单合并回原始配置，保留 input/output 等未编辑字段和未知相册的旧封面。
 * form: { title, footer, footerLink, startDate, startYear, albumSort, albumOrder, covers: {album: cover}, footerSocial, fonts }
 */
export function applyGallerySettings(original, form) {
  if (!isPlainObject(original)) throw new Error('原始配置无效');
  if (!isPlainObject(form)) throw new Error('设置表单无效');
  const next = JSON.parse(JSON.stringify(original));

  next.title = requireText(form.title, '站点标题', { required: true, max: 120 });
  next.footer = requireText(form.footer, '页脚名称', { required: true, max: 120 });
  next['footer-link'] = validateFooterLink(form.footerLink);

  const startDate = validateStartDate(form.startDate ?? '');
  const startYear = validateStartYear(form.startYear ?? '');
  if (startDate) next['start-date'] = startDate; else delete next['start-date'];
  if (startYear) next['start-year'] = Number(startYear); else delete next['start-year'];

  // 相册排序：方案写入 album-sort；手动顺序写入 album-order（仅 custom 模式使用，但切回方案仍保留草稿）
  if (form.albumSort !== undefined) next['album-sort'] = validateAlbumSort(form.albumSort);
  if (form.albumOrder !== undefined) {
    const albumOrder = validateAlbumOrder(form.albumOrder);
    if (albumOrder.length) next['album-order'] = albumOrder; else delete next['album-order'];
  }

  // 旧版内置 Brand / 专用字体配置全部废弃；保存设置时顺便从 config.json 中清理。
  delete next['title-font'];
  delete next['footer-font'];
  delete next['global-font'];

  const existing = isPlainObject(next.galleries) ? next.galleries : {};
  const galleries = JSON.parse(JSON.stringify(existing));
  if (form.covers !== undefined) {
    if (!isPlainObject(form.covers)) throw new Error('封面设置格式无效');
    for (const [album, rawCover] of Object.entries(form.covers)) {
      if (!album || album.includes('/') || album.includes('\\') || album.startsWith('.')) throw new Error(`相册名无效：${album}`);
      const cover = validateCover(rawCover ?? '');
      if (!cover) {
        if (isPlainObject(galleries[album])) {
          delete galleries[album].cover;
          if (Object.keys(galleries[album]).length === 0) delete galleries[album];
        }
      } else {
        galleries[album] = { ...(isPlainObject(galleries[album]) ? galleries[album] : {}), cover };
      }
    }
  }
  if (Object.keys(galleries).length > 0) next.galleries = galleries; else delete next.galleries;

  // Footer 第二行：未提供时保留原配置；提供时与 HomePage 相同的规则整体校验
  if (form.footerSocial !== undefined) {
    next['footer-social'] = validateFooterSocial(form.footerSocial);
  }
  // 在线字体设置（参考 HomePage）：四区域全部使用新版 fontA/fontB
  if (form.fonts !== undefined) {
    next.fonts = validateSiteFonts(form.fonts);
  }
  return next;
}

export function serializeGalleryConfig(config) {
  return JSON.stringify(config, null, 2) + '\n';
}
