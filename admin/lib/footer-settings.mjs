/**
 * Gallery Footer 第二行设置（参考 HomePage src/services/footerSettings.ts）。
 * 保存到 albums/config.json 的 footer-social 字段：
 *   { "secondLineEnabled": true, "links": [{ name, url, icon, enabled }, ...] }
 * 第一行网站文本/链接仍沿用 footer / footer-link 两个顶层字段，保持老配置兼容。
 */

export const MAX_FOOTER_LINKS = 50;
export const MAX_NAME_LENGTH = 100;
export const MAX_URL_LENGTH = 2048;
export const MAX_ICON_LENGTH = 100;

export const DEFAULT_FOOTER_LINKS = Object.freeze([
  Object.freeze({ name: 'Github', url: 'https://github.com/GWen124', icon: 'Github', enabled: true }),
  Object.freeze({ name: 'Blog', url: 'https://blog.gw124.com/', icon: 'Blog', enabled: true }),
  Object.freeze({ name: 'Email', url: 'mailto:admin@gw124.com', icon: 'Envelope', enabled: true }),
  Object.freeze({ name: 'Telegram', url: 'https://t.me/WenGe124_Bot', icon: 'Telegram', enabled: true }),
]);

export class FooterValidationError extends Error {
  constructor(issues) {
    super(issues.join('；'));
    this.name = 'FooterValidationError';
    this.issues = issues;
  }
}

function isRecord(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

export function cloneFooterLinks(links = DEFAULT_FOOTER_LINKS) {
  return links.map((item) => ({ name: item.name, url: item.url, icon: item.icon, enabled: item.enabled }));
}

export function defaultFooterSocial() {
  return { secondLineEnabled: true, links: cloneFooterLinks() };
}

/** Footer 第二行链接只允许 http(s) 或 mailto；http(s) 不允许内嵌账号密码。 */
export function isAllowedFooterUrl(raw) {
  if (typeof raw !== 'string' || !raw.trim() || raw.length > MAX_URL_LENGTH) return false;
  let parsed;
  try { parsed = new URL(raw.trim()); } catch { return false; }
  if (!['http:', 'https:', 'mailto:'].includes(parsed.protocol)) return false;
  if ((parsed.protocol === 'http:' || parsed.protocol === 'https:') && (parsed.username || parsed.password)) return false;
  if ((parsed.protocol === 'http:' || parsed.protocol === 'https:') && !parsed.hostname) return false;
  if (parsed.protocol === 'mailto:' && !parsed.pathname) return false;
  return true;
}

/** 校验并规范化；任何一项不合法都整体拒绝，避免发布半截数据。 */
export function validateFooterSocial(input) {
  if (!isRecord(input)) throw new FooterValidationError(['Footer 设置格式无效']);
  const issues = [];
  if (typeof input.secondLineEnabled !== 'boolean') issues.push('Footer：第二行显示开关必须是布尔值');

  const links = [];
  if (!Array.isArray(input.links)) {
    issues.push('Footer：链接列表必须是数组');
  } else if (input.links.length > MAX_FOOTER_LINKS) {
    issues.push(`Footer：第二行链接最多 ${MAX_FOOTER_LINKS} 个`);
  } else {
    input.links.forEach((raw, index) => {
      const label = `Footer 第 ${index + 1} 个链接`;
      if (!isRecord(raw)) { issues.push(`${label}：格式无效`); return; }
      const name = typeof raw.name === 'string' ? raw.name.trim() : '';
      const url = typeof raw.url === 'string' ? raw.url.trim() : '';
      const icon = typeof raw.icon === 'string' ? raw.icon.trim() : '';
      const enabled = typeof raw.enabled === 'undefined' ? true : raw.enabled;
      if (!name) issues.push(`${label}：名称不能为空`);
      else if (name.length > MAX_NAME_LENGTH) issues.push(`${label}：名称不能超过 ${MAX_NAME_LENGTH} 个字符`);
      if (!url) issues.push(`${label}：URL 不能为空`);
      else if (url.length > MAX_URL_LENGTH) issues.push(`${label}：URL 过长`);
      else if (!isAllowedFooterUrl(url)) issues.push(`${label}：URL 只允许 http://、https:// 或 mailto:`);
      if (icon.length > MAX_ICON_LENGTH) issues.push(`${label}：图标名不能超过 ${MAX_ICON_LENGTH} 个字符`);
      if (typeof enabled !== 'boolean') issues.push(`${label}：显示开关必须是布尔值`);
      if (typeof enabled === 'boolean') links.push({ name, url, icon, enabled });
    });
  }
  if (issues.length) throw new FooterValidationError(issues);
  return { secondLineEnabled: input.secondLineEnabled, links };
}

/** 读取 config.footer-social；缺失时与 HomePage 一样使用内置默认社交链接。 */
export function footerSocialFromConfig(config) {
  const raw = isRecord(config) ? config['footer-social'] : undefined;
  if (raw === undefined || raw === null) return defaultFooterSocial();
  try { return validateFooterSocial(raw); } catch { return defaultFooterSocial(); }
}

/** 后台草稿操作：新增一条默认链接（与 HomePage 的 addFooterLink 一致）。 */
export function createFooterLink() {
  return { name: '', url: 'https://', icon: 'Link', enabled: true };
}

/** 生成用于展示的可见链接（enabled=false 仅在后台保留）。 */
export function visibleFooterLinks(settings) {
  return (settings?.links || []).filter((item) => item.enabled);
}

/** 在图标库中按名称/中文别名搜索；图标数据由构建器从 HomePage 同源 xicon 列表生成。 */
export function searchFooterIcons(iconData, query) {
  const icons = iconData?.icons || {};
  const aliases = iconData?.aliases || {};
  const names = Array.isArray(iconData?.names) ? iconData.names : Object.keys(icons);
  const keywords = String(query || '').trim().toLowerCase().split(/\s+/).filter(Boolean);
  return names.filter((name) => {
    if (!icons[name]) return false;
    const haystack = `${name} ${aliases[name] || ''}`.toLowerCase();
    return keywords.every((word) => haystack.includes(word));
  });
}
