/**
 * Gallery 自用配置（albums/config.json）的表单映射、校验与规范化。
 * 生成器 build_gallery.py 对应支持这些字段；后台不修改 input / output 等部署路径。
 */

import { footerSocialFromConfig, validateFooterSocial } from './footer-settings.mjs';
import { siteFontsFromConfig, validateSiteFonts } from './font-settings.mjs';

export const FONT_KEYS = ['title-font', 'footer-font', 'global-font'];
const FONT_RE = /^[\p{L}\p{N}\s,'"._()\-]+$/u;
const CONTROL_RE = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/;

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

/** 字体值允许 brand、空（系统字体）或安全的 CSS font-family 栈；拒绝分号/大括号等注入。 */
export function validateFont(value, label = '字体') {
  const text = requireText(value, label, { max: 200 });
  if (!text) return '';
  if (text !== 'brand' && !FONT_RE.test(text)) {
    throw new Error(`${label}只能填 brand、留空，或由字体名/引号/逗号组成的 CSS font-family`);
  }
  return text;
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
  return {
    title: typeof config.title === 'string' ? config.title : 'Image Gallery',
    footer: typeof config.footer === 'string' ? config.footer : 'Gallery',
    footerLink: typeof config['footer-link'] === 'string' ? config['footer-link'] : '#',
    startDate: config['start-date'] == null ? '' : String(config['start-date']),
    startYear: config['start-year'] == null ? '' : String(config['start-year']),
    titleFont: typeof config['title-font'] === 'string' ? config['title-font'] : '',
    footerFont: typeof config['footer-font'] === 'string' ? config['footer-font'] : '',
    globalFont: typeof config['global-font'] === 'string' ? config['global-font'] : '',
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
 * form: { title, footer, footerLink, startDate, startYear, titleFont, footerFont, globalFont, covers: {album: cover} }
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

  next['title-font'] = validateFont(form.titleFont ?? '', '标题字体');
  next['footer-font'] = validateFont(form.footerFont ?? '', '页脚字体');
  next['global-font'] = validateFont(form.globalFont ?? '', '全局字体');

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
  // 在线字体设置（参考 HomePage）：四区域 fontA/fontB/useDedicated；旧 title-font 等仍作为专用字体后备保留
  if (form.fonts !== undefined) {
    next.fonts = validateSiteFonts(form.fonts);
  }
  return next;
}

export function serializeGalleryConfig(config) {
  return JSON.stringify(config, null, 2) + '\n';
}
