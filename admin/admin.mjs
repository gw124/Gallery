/**
 * Gallery 站内管理后台（管理员单人使用）。
 * 登录：GitHub OAuth App → Cloudflare Worker 换 token 并校验 ADMIN_USERS（与 HomePage 相同方案）。
 * 上传：浏览器用管理员 token 调用 GitHub Git Data API，把媒体直接提交到配置的内容分支（本仓库为 main）；
 *       该分支的 push 自动触发 main 的发布流。全程不需要到 GitHub 网页操作。
 */
import {
  GitHubApiError,
  fetchGitHubUser,
  getBranchSnapshot,
  readRepositoryFile,
  parseGalleryConfig,
  publishCommit,
  listAlbumsFromTree,
  planMediaRename,
  planAlbumRename,
  sanitizeAlbumName,
  sanitizeFileName,
  uniqueMediaPath,
  validateFileSize,
  mediaKind,
  formatBytes,
  encodeBase64Utf8,
  findPublishRun,
  MAX_BATCH_FILES,
  MAX_BATCH_BYTES,
} from './lib/github.mjs';
import {
  formFromConfig,
  coverForAlbum,
  applyGallerySettings,
  serializeGalleryConfig,
  migrateRenamedPaths,
  DEFAULT_FAVICON,
} from './lib/settings.mjs';
import {
  MAX_FOOTER_LINKS,
  defaultFooterSocial,
  cloneFooterLinks,
  createFooterLink,
  searchFooterIcons,
} from './lib/footer-settings.mjs';
import {
  CN_FONT_PRESETS,
  EN_FONT_PRESETS,
  defaultSiteFonts,
  cloneSiteFonts,
  matchFontPreset,
  buildFontFamilyStack,
  ensurePreviewFontLoaded,
} from './lib/font-settings.mjs';

const cfg = window.GALLERY_ADMIN_CONFIG || {};
const OAUTH = {
  clientId: String(cfg.clientId || '').trim(),
  workerUrl: String(cfg.workerUrl || '').trim().replace(/\/+$/, ''),
  redirectUri: String(cfg.redirectUri || '').trim() || new URL('./', window.location.href).href,
  adminUsers: (Array.isArray(cfg.adminUsers) ? cfg.adminUsers : String(cfg.adminUsers || 'GWen124').split(','))
    .map((u) => String(u).trim().replace(/^@/, '').toLowerCase()).filter(Boolean),
};
const REPO = {
  owner: String(cfg.repoOwner || 'GWen124').trim(),
  name: String(cfg.repoName || 'Gallery').trim(),
  branch: String(cfg.contentBranch || 'main').trim(),
};
const AUTH_STORAGE_KEY = 'gallery_admin_github_auth_v1';
const STATE_STORAGE_KEY = 'gallery_admin_oauth_state_v1';
const POLL_INTERVAL_MS = 4000;
const POLL_MAX_ATTEMPTS = 150;

const state = {
  token: null,
  refreshToken: null,
  expiresAt: null,
  scope: '',
  user: null,
  tree: [],
  albums: [],
  config: null,
  configText: '',
  queue: [],
  busy: false,
  pollSeq: 0,
  footerDraft: defaultFooterSocial(),
  fontsDraft: defaultSiteFonts(),
  albumOrderDraft: [],
  albumOrderUnlisted: new Set(),
  draggingAlbum: null,
  renameTarget: null,
  iconData: null,
  iconTargetIndex: null,
  activeTab: 'upload',
};

// Gallery 实际存在的四个字体区域；参考 HomePage 的五个区域（品牌栏/副标题在 Gallery 中不存在）。
const FONT_REGION_META = [
  { key: 'header', title: '网站主标题字体', note: '顶部大标题；使用新版在线字体，可分别选择中文主字体与英文/数字字体', preview: 'Image Gallery · Orbitron 0123456789 · 中文标题预览' },
  { key: 'cards', title: '相册卡片字体', note: '首页 / 相册页的相册名称与媒体计数；独立于全局正文字体设置', preview: '精选作品 · 110 Photos · 0123456789' },
  { key: 'global', title: '全局正文字体', note: '页面正文、面包屑、日期与说明文字；使用新版在线字体', preview: '正文预览 Hello World 0123456789 · 简洁现代的画廊' },
  { key: 'footer', title: '页脚字体', note: '两行页脚的全部文字，包括版权、Powered by 与社交链接；独立配置在线字体', preview: 'Copyright © 2025-2026 · Github Blog Email 0123456789' },
];


const $ = (id) => document.getElementById(id);

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function showBanner(message, type = 'info') {
  const box = $('banner');
  if (!message) { box.hidden = true; box.textContent = ''; return; }
  box.hidden = false;
  box.className = `banner ${type}`;
  box.textContent = message;
}

function delay(ms) { return new Promise((resolve) => setTimeout(resolve, ms)); }
function errorMessage(error) { return error instanceof Error ? error.message : String(error); }

/* ------------------------------------------------------------------ 后台分区导航（共用同一个数据源，不做账号隔离） */

const ADMIN_TAB_NAMES = ['upload', 'site', 'fonts', 'footer', 'content'];
const SETTINGS_TAB_NAMES = new Set(['site', 'fonts', 'footer']);

function readAdminTabFromLocation() {
  const name = decodeURIComponent(String(window.location.hash || '').replace(/^#\/?/, ''));
  return ADMIN_TAB_NAMES.includes(name) ? name : 'upload';
}

/** 切换后台当前版面；所有版面读写同一份仓库内容与 config.json。 */
function activateAdminTab(name, { updateHash = true, scroll = true, focusTab = false } = {}) {
  const target = ADMIN_TAB_NAMES.includes(name) ? name : 'upload';
  state.activeTab = target;
  document.querySelectorAll('[data-admin-tab]').forEach((button) => {
    const active = button.dataset.adminTab === target;
    button.classList.toggle('is-active', active);
    button.setAttribute('aria-selected', active ? 'true' : 'false');
    button.tabIndex = active ? 0 : -1;
    if (active && focusTab) button.focus();
  });
  document.querySelectorAll('.admin-view[data-view]').forEach((panel) => {
    panel.hidden = panel.dataset.view !== target;
  });
  const saveBar = $('settings-save-bar');
  if (saveBar) saveBar.hidden = !SETTINGS_TAB_NAMES.has(target);
  const dashboard = $('dashboard');
  if (dashboard) dashboard.dataset.activeTab = target;
  if (updateHash) {
    try {
      const url = new URL(window.location.href);
      url.hash = target;
      window.history.replaceState(window.history.state, document.title, `${url.pathname}${url.search}${url.hash}`);
    } catch { /* 忽略不可写的历史记录 */ }
  }
  if (scroll) window.scrollTo({ top: 0, behavior: 'smooth' });
}

/* ------------------------------------------------------------------ OAuth（参考 HomePage auth.ts） */

function randomState() {
  const bytes = new Uint8Array(24);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}

function cleanOAuthParams() {
  const url = new URL(window.location.href);
  ['code', 'state', 'error', 'error_description', 'error_uri'].forEach((key) => url.searchParams.delete(key));
  window.history.replaceState({}, document.title, `${url.pathname}${url.search}${url.hash}`);
}

function clearStoredAuth() {
  try { localStorage.removeItem(AUTH_STORAGE_KEY); } catch { /* ignore */ }
  try { sessionStorage.removeItem(STATE_STORAGE_KEY); } catch { /* ignore */ }
}

function persistAuth() {
  if (!state.token || !state.user) return;
  try {
    localStorage.setItem(AUTH_STORAGE_KEY, JSON.stringify({
      accessToken: state.token, refreshToken: state.refreshToken, expiresAt: state.expiresAt,
      scope: state.scope, user: state.user,
    }));
  } catch { /* 存储不可用时仅保留本次会话 */ }
}

function restoreAuth() {
  try {
    const raw = localStorage.getItem(AUTH_STORAGE_KEY);
    if (!raw) return;
    const saved = JSON.parse(raw);
    if (!saved || typeof saved.accessToken !== 'string' || !saved.accessToken || !saved.user || typeof saved.user.login !== 'string') {
      clearStoredAuth(); return;
    }
    state.token = saved.accessToken;
    state.refreshToken = typeof saved.refreshToken === 'string' ? saved.refreshToken : null;
    state.expiresAt = typeof saved.expiresAt === 'number' ? saved.expiresAt : null;
    state.scope = typeof saved.scope === 'string' ? saved.scope : '';
    state.user = { login: saved.user.login, name: saved.user.name || saved.user.login, avatar_url: saved.user.avatar_url || '' };
  } catch { clearStoredAuth(); }
}

function logout(message = '') {
  state.token = null; state.refreshToken = null; state.expiresAt = null; state.scope = ''; state.user = null;
  state.tree = []; state.albums = []; state.config = null; state.configText = ''; state.queue = [];
  state.pollSeq += 1;
  state.footerDraft = defaultFooterSocial(); state.fontsDraft = defaultSiteFonts(); state.albumOrderDraft = []; state.albumOrderUnlisted = new Set(); state.draggingAlbum = null; state.iconTargetIndex = null;
  state.renameTarget = null;
  const picker = $('icon-picker'); if (picker) picker.hidden = true;
  const renameModal = $('rename-modal'); if (renameModal) renameModal.hidden = true;
  clearStoredAuth();
  $('dashboard').hidden = true;
  $('user-area').hidden = true;
  $('upload-queue').textContent = '';
  $('albums-library').textContent = '';
  $('covers-list').textContent = '';
  if (message) showBanner(message, 'warn');
}

const OAUTH_ENABLED = Boolean(OAUTH.clientId && OAUTH.workerUrl && OAUTH.adminUsers.length);

async function postWorker(path, body) {
  let response;
  try {
    response = await fetch(`${OAUTH.workerUrl}${path}`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
    });
  } catch { throw new Error('无法连接登录服务，请检查网络或 Worker 配置'); }
  const data = await response.json().catch(() => null);
  if (!response.ok || !data || data.error) {
    const raw = data && typeof data.error === 'string' ? data.error : `登录服务返回 HTTP ${response.status}`;
    if (raw.startsWith('UNAUTHORIZED:')) throw new Error(`GitHub 账号 @${raw.slice('UNAUTHORIZED:'.length)} 不在本站管理员白名单中`);
    throw new Error(raw || 'GitHub 登录失败');
  }
  return data;
}

async function applyTokenResponse(data, previousRefreshToken) {
  if (!data.access_token) throw new Error('GitHub 未返回访问令牌');
  const user = await fetchGitHubUser(data.access_token);
  if (!OAUTH.adminUsers.includes(user.login.toLowerCase())) throw new Error(`当前 GitHub 账号 @${user.login} 不是本站管理员`);
  state.token = data.access_token;
  state.refreshToken = data.refresh_token || previousRefreshToken || null;
  state.expiresAt = typeof data.expires_in === 'number' ? Date.now() + data.expires_in * 1000 : null;
  state.scope = typeof data.scope === 'string' ? data.scope : '';
  state.user = user;
  persistAuth();
}

async function refreshAccessToken() {
  if (!state.refreshToken) return false;
  const previous = state.refreshToken;
  try {
    const data = await postWorker('/refresh', { refresh_token: previous });
    await applyTokenResponse(data, previous);
    return true;
  } catch (error) {
    console.warn('刷新 GitHub 登录失败：', errorMessage(error));
    return false;
  }
}

async function getValidToken() {
  if (!state.token) throw new Error('请先使用 GitHub 登录');
  if (state.expiresAt && state.refreshToken && Date.now() + 60 * 1000 >= state.expiresAt) {
    const refreshed = await refreshAccessToken();
    if (!refreshed) { logout('GitHub 登录已过期，请重新登录'); throw new Error('GitHub 登录已过期，请重新登录'); }
  }
  return state.token;
}

function loginWithGitHub() {
  if (!OAUTH_ENABLED) { showBanner('后台尚未配置 GitHub 登录（缺少 Client ID 或 Worker URL）', 'warn'); return; }
  const stateValue = randomState();
  try { sessionStorage.setItem(STATE_STORAGE_KEY, stateValue); }
  catch { showBanner('浏览器禁止了 sessionStorage，无法安全发起登录', 'error'); return; }
  const params = new URLSearchParams({
    client_id: OAUTH.clientId,
    redirect_uri: OAUTH.redirectUri,
    scope: 'public_repo read:user',
    state: stateValue,
    allow_signup: 'false',
  });
  window.location.assign(`https://github.com/login/oauth/authorize?${params.toString()}`);
}

async function handleOAuthCallback() {
  const params = new URLSearchParams(window.location.search);
  const code = params.get('code');
  const returnedState = params.get('state');
  const oauthError = params.get('error');
  if (!code && !returnedState && !oauthError) return false;

  let savedState = null;
  try { savedState = sessionStorage.getItem(STATE_STORAGE_KEY); } catch { /* ignore */ }
  const errorDescription = params.get('error_description');
  cleanOAuthParams();
  try { sessionStorage.removeItem(STATE_STORAGE_KEY); } catch { /* ignore */ }

  if (oauthError) throw new Error(errorDescription || `GitHub 授权失败：${oauthError}`);
  if (!code || !returnedState || !savedState || returnedState !== savedState) throw new Error('登录状态校验失败，请重新点击登录');
  const data = await postWorker('/callback', { code, redirect_uri: OAUTH.redirectUri });
  await applyTokenResponse(data);
  return true;
}

function renderUserArea() {
  const loggedIn = Boolean(state.token && state.user);
  $('user-area').hidden = !loggedIn;
  if (!loggedIn) return;
  $('user-login').textContent = `@${state.user.login}`;
  const avatar = $('user-avatar');
  if (/^https:\/\//.test(state.user.avatar_url || '')) { avatar.src = state.user.avatar_url; avatar.hidden = false; } else avatar.hidden = true;
}

function checkWriteScope() {
  const scopes = state.scope.split(/[ ,]+/).filter(Boolean);
  if (scopes.length && !scopes.includes('public_repo') && !scopes.includes('repo')) {
    return '本次 GitHub 授权不包含公共仓库写入权限（public_repo）。请退出后重新登录并在授权页同意。';
  }
  return '';
}

/* ------------------------------------------------------------------ 工作区加载与渲染 */

function tokenOptions() { return {}; }

async function loadWorkspace(preferredAlbum = null) {
  const token = await getValidToken();
  const snapshot = await getBranchSnapshot(token, REPO.owner, REPO.name, REPO.branch, tokenOptions());
  const configText = await readRepositoryFile(token, REPO.owner, REPO.name, 'config.json', REPO.branch, tokenOptions());
  const config = parseGalleryConfig(configText);
  state.tree = snapshot.entries;
  state.albums = listAlbumsFromTree(snapshot.entries);
  state.configText = configText;
  state.config = config;

  $('repo-label').textContent = `${REPO.owner}/${REPO.name}`;
  $('branch-label').textContent = REPO.branch;
  const totalFiles = state.albums.reduce((sum, album) => sum + album.count, 0);
  $('stats-label').textContent = `${state.albums.length} 个相册 · ${totalFiles} 个媒体`;

  renderAlbumSelect(preferredAlbum);
  fillSettingsForm();
  renderCovers();
  renderLibrary();
  renderQueue();
  updateActionButtons();
}

function renderAlbumSelect(preferredAlbum) {
  const select = $('album-select');
  select.textContent = '';
  for (const album of state.albums) {
    const option = el('option', '', `${album.name}（${album.count}）`);
    option.value = album.name;
    select.appendChild(option);
  }
  const newOption = el('option', '', '＋ 新建相册…');
  newOption.value = '__new__';
  select.appendChild(newOption);
  if (preferredAlbum && state.albums.some((a) => a.name === preferredAlbum)) select.value = preferredAlbum;
  else if (state.albums.length === 0) select.value = '__new__';
  syncNewAlbumVisibility();
}

function syncNewAlbumVisibility() {
  $('new-album-row').hidden = $('album-select').value !== '__new__';
}

function formatConfigError(error) {
  return `读取 ${REPO.branch} 分支的 config.json 失败：${errorMessage(error)}`;
}

function updateFaviconPreview(rawValue) {
  const img = $('favicon-preview');
  if (!img) return;
  const box = img.closest('.favicon-preview-box');
  const value = String(rawValue || '').trim() || DEFAULT_FAVICON;
  let url;
  try { url = new URL(value, new URL('../', window.location.href)); } catch { url = null; }
  if (!url || !['http:', 'https:'].includes(url.protocol)) {
    img.removeAttribute('src');
    if (box) { box.classList.remove('is-loading'); box.classList.add('is-invalid'); }
    return;
  }
  if (box) { box.classList.remove('is-invalid'); box.classList.add('is-loading'); }
  img.onload = () => { if (box) { box.classList.remove('is-loading'); box.classList.remove('is-invalid'); } };
  img.onerror = () => { if (box) { box.classList.remove('is-loading'); box.classList.add('is-invalid'); } };
  img.src = url.href;
}

function fillSettingsForm() {
  const form = formFromConfig(state.config || {});
  $('setting-title').value = form.title;
  $('setting-footer').value = form.footer;
  $('setting-footer-link').value = form.footerLink;
  $('setting-favicon').value = form.favicon;
  updateFaviconPreview(form.favicon);
  // 界面只填写起始年份；兼容读取旧配置的 start-date（可带月日）或 start-year
  const copyrightSource = String(form.startDate || form.startYear || '').trim();
  const copyrightYear = copyrightSource.match(/^(\d{4})/);
  $('setting-start-date').value = copyrightYear ? copyrightYear[1] : '';
  state.albumOrderDraft = mergeAlbumOrder(form.albumOrder, state.albums);
  const savedOrder = new Set(Array.isArray(form.albumOrder) ? form.albumOrder : []);
  // 已经保存过手动顺序时，新出现且尚未排入的相册标记“新增”，它们当前按默认规则排最后
  state.albumOrderUnlisted = new Set(savedOrder.size ? state.albumOrderDraft.filter((name) => !savedOrder.has(name)) : []);
  renderAlbumOrderEditor();
  state.fontsDraft = cloneSiteFonts(form.fonts || defaultSiteFonts());
  renderFontsEditor();
  const social = form.footerSocial || defaultFooterSocial();
  state.footerDraft = { secondLineEnabled: Boolean(social.secondLineEnabled), links: cloneFooterLinks(social.links) };
  $('footer-second-line-enabled').checked = state.footerDraft.secondLineEnabled;
  renderFooterEditor();
}

/* ------------------------------ 相册手动排序 ------------------------------ */

function albumDisplayName(name) {
  const match = String(name || '').match(/^\d+[-_.\s]+(.+)$/);
  return match ? match[1] : String(name || '');
}

function defaultAlbumOrder() {
  return state.albums.map((album) => album.name)
    .sort((a, b) => a.localeCompare(b, 'zh-CN', { numeric: true, sensitivity: 'base' }));
}

/** 将配置里保存的顺序与当前实际相册合并：已存在但未列出的新相册追加到末尾。 */
function mergeAlbumOrder(savedOrder, albums) {
  const available = new Set((albums || []).map((album) => album.name));
  const merged = [];
  const seen = new Set();
  for (const raw of Array.isArray(savedOrder) ? savedOrder : []) {
    const name = String(raw || '').trim();
    if (available.has(name) && !seen.has(name)) { seen.add(name); merged.push(name); }
  }
  for (const album of albums || []) {
    if (!seen.has(album.name)) { seen.add(album.name); merged.push(album.name); }
  }
  return merged;
}

function moveAlbumOrder(index, offset) {
  if (state.busy) return;
  const target = index + offset;
  const order = state.albumOrderDraft || [];
  if (index < 0 || target < 0 || index >= order.length || target >= order.length) return;
  [order[index], order[target]] = [order[target], order[index]];
  renderAlbumOrderEditor();
}

function reorderAlbumOrder(draggedName, targetName, placeAfter) {
  const order = [...(state.albumOrderDraft || [])];
  if (draggedName === targetName) return;
  const from = order.indexOf(draggedName);
  if (from < 0 || order.indexOf(targetName) < 0) return;
  const [moved] = order.splice(from, 1);
  const target = order.indexOf(targetName);
  if (target < 0) return;
  order.splice(placeAfter ? target + 1 : target, 0, moved);
  state.albumOrderDraft = order;
  renderAlbumOrderEditor();
}

function renderAlbumOrderEditor() {
  const host = $('album-order-list');
  host.textContent = '';
  const order = Array.isArray(state.albumOrderDraft) ? state.albumOrderDraft : [];
  if (!order.length) {
    host.appendChild(el('li', 'album-order-empty', '当前没有可排序的相册。上传第一张媒体后再来调整顺序。'));
    return;
  }
  const counts = new Map((state.albums || []).map((album) => [album.name, album.count || 0]));
  order.forEach((name, index) => {
    const item = el('li', 'album-order-item');
    item.dataset.orderName = name;
    item.draggable = !state.busy;
    item.appendChild(el('span', 'order-drag-handle', '⋮⋮'));
    item.appendChild(el('span', 'order-rank', String(index + 1).padStart(2, '0')));
    const info = el('div', 'order-info');
    info.appendChild(el('strong', '', albumDisplayName(name)));
    const folder = name !== albumDisplayName(name) ? `文件夹 ${name} · ` : '';
    info.appendChild(el('small', '', `${folder}${counts.get(name) || 0} 个媒体`));
    item.appendChild(info);
    if (state.albumOrderUnlisted && state.albumOrderUnlisted.has(name)) {
      const badge = el('span', 'order-new-badge', '新增');
      badge.title = '新出现的相册尚未手动排入，保存前按默认规则排在最后';
      item.appendChild(badge);
    }
    const controls = el('div', 'order-controls');
    const makeButton = (text, label, locked, handler) => {
      const button = el('button', 'icon-btn order-btn', text);
      button.type = 'button'; button.title = label; button.setAttribute('aria-label', label);
      button.dataset.locked = locked ? '1' : '0';
      button.disabled = locked || state.busy;
      button.addEventListener('click', handler);
      return button;
    };
    controls.appendChild(makeButton('↑', `上移 ${name}`, index === 0, () => moveAlbumOrder(index, -1)));
    controls.appendChild(makeButton('↓', `下移 ${name}`, index === order.length - 1, () => moveAlbumOrder(index, 1)));
    item.appendChild(controls);

    item.addEventListener('dragstart', (event) => {
      if (state.busy) { event.preventDefault(); return; }
      state.draggingAlbum = name;
      item.classList.add('is-dragging');
      if (event.dataTransfer) { event.dataTransfer.effectAllowed = 'move'; try { event.dataTransfer.setData('text/plain', name); } catch { /* ignore */ } }
    });
    item.addEventListener('dragend', () => {
      state.draggingAlbum = null;
      item.classList.remove('is-dragging', 'drag-over-before', 'drag-over-after');
    });
    item.addEventListener('dragover', (event) => {
      if (state.busy || !state.draggingAlbum || state.draggingAlbum === name) return;
      event.preventDefault();
      const rect = item.getBoundingClientRect();
      const after = event.clientY > rect.top + rect.height / 2;
      item.classList.toggle('drag-over-before', !after);
      item.classList.toggle('drag-over-after', after);
      if (event.dataTransfer) event.dataTransfer.dropEffect = 'move';
    });
    item.addEventListener('dragleave', () => item.classList.remove('drag-over-before', 'drag-over-after'));
    item.addEventListener('drop', (event) => {
      const dragged = state.draggingAlbum;
      if (state.busy || !dragged || dragged === name) return;
      event.preventDefault();
      const rect = item.getBoundingClientRect();
      const after = event.clientY > rect.top + rect.height / 2;
      state.draggingAlbum = null;
      reorderAlbumOrder(dragged, name, after);
    });
    host.appendChild(item);
  });
}

/* ------------------------------ 在线字体编辑器（参考 HomePage FontRegionEditor） ------------------------------ */

function refreshFontPreview(regionKey, preview) {
  if (!preview || !state.fontsDraft) return;
  const cfg = state.fontsDraft[regionKey];
  const meta = FONT_REGION_META.find((item) => item.key === regionKey);
  if (!cfg || !meta) return;
  ensurePreviewFontLoaded(cfg.fontA, regionKey, 'a');
  ensurePreviewFontLoaded(cfg.fontB, regionKey, 'b');
  preview.style.fontFamily = buildFontFamilyStack(cfg.fontA, cfg.fontB, regionKey);
}

function renderFontsEditor() {
  const host = $('fonts-editor');
  host.textContent = '';
  if (!state.fontsDraft) state.fontsDraft = defaultSiteFonts();
  for (const meta of FONT_REGION_META) {
    const key = meta.key;
    const cfg = state.fontsDraft[key];
    const row = el('div', 'font-region');
    row.dataset.fontRegion = key;

    const head = el('div', 'font-region-head');
    const title = el('div', 'font-region-title');
    title.appendChild(el('strong', '', meta.title));
    title.appendChild(el('span', '', meta.note));
    head.appendChild(title);
    row.appendChild(head);

    const grid = el('div', 'font-pair-grid');
    const makePresetSelect = (presets, field, label) => {
      const select = document.createElement('select');
      select.className = 'font-control'; select.setAttribute('aria-label', label);
      const custom = el('option', '', '当前为自定义（见下方输入框）'); custom.value = '__custom__'; custom.disabled = true; select.appendChild(custom);
      for (const preset of presets) { const option = el('option', '', preset.label); option.value = preset.value; select.appendChild(option); }
      select.value = matchFontPreset(cfg[field], presets);
      select.disabled = state.busy;
      return select;
    };
    const cnSelect = makePresetSelect(CN_FONT_PRESETS, 'fontA', `${meta.title}：快速选择中文字体`);
    const enSelect = makePresetSelect(EN_FONT_PRESETS, 'fontB', `${meta.title}：快速选择英文数字字体`);
    grid.appendChild(cnSelect); grid.appendChild(enSelect);

    const makeTextInput = (field, placeholder, label) => {
      const input = document.createElement('input');
      input.type = 'text'; input.className = 'font-control'; input.maxLength = 500;
      input.value = cfg[field]; input.placeholder = placeholder; input.autocomplete = 'off'; input.spellcheck = false;
      input.setAttribute('aria-label', label);
      input.disabled = state.busy;
      return input;
    };
    const aInput = makeTextInput('fontA', '自定义中文字体名，或 Google Fonts CSS / 字体文件直链', `${meta.title}：中文字体名或直链`);
    const bInput = makeTextInput('fontB', '自定义英文/数字字体名，或 Google Fonts CSS / 字体文件直链', `${meta.title}：英文数字字体名或直链`);
    grid.appendChild(aInput); grid.appendChild(bInput);
    row.appendChild(grid);

    const preview = el('div', 'font-region-preview', meta.preview);
    preview.dataset.fontPreview = key;
    row.appendChild(preview);
    host.appendChild(row);

    cnSelect.addEventListener('change', () => {
      if (!CN_FONT_PRESETS.some((preset) => preset.value === cnSelect.value)) return;
      cfg.fontA = cnSelect.value; aInput.value = cnSelect.value; refreshFontPreview(key, preview);
    });
    enSelect.addEventListener('change', () => {
      if (!EN_FONT_PRESETS.some((preset) => preset.value === enSelect.value)) return;
      cfg.fontB = enSelect.value; bInput.value = enSelect.value; refreshFontPreview(key, preview);
    });
    aInput.addEventListener('input', () => { cfg.fontA = aInput.value; refreshFontPreview(key, preview); });
    bInput.addEventListener('input', () => { cfg.fontB = bInput.value; refreshFontPreview(key, preview); });
    refreshFontPreview(key, preview);
  }
}

/* ------------------------------ Footer 第二行编辑器（参考 HomePage） ------------------------------ */

function createFooterIconElement(iconName) {
  const icons = state.iconData && state.iconData.icons ? state.iconData.icons : {};
  const normalized = String(iconName || '').trim().replace(/^(xicon:|fa:)/i, '');
  const entry = icons[normalized] || icons.Link;
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('class', 'footer-link-icon-svg');
  svg.setAttribute('viewBox', entry && entry.viewBox ? entry.viewBox : '0 0 512 512');
  svg.setAttribute('width', '18'); svg.setAttribute('height', '18');
  svg.setAttribute('fill', 'currentColor'); svg.setAttribute('aria-hidden', 'true'); svg.setAttribute('focusable', 'false');
  if (entry && typeof entry.body === 'string') {
    // 图标 body 来自构建产物内的受信任 @vicons/fa 数据，不是用户输入
    svg.innerHTML = entry.body;
  }
  return svg;
}

function renderFooterEditor() {
  const host = $('footer-links-manager');
  host.textContent = '';
  const draft = state.footerDraft || defaultFooterSocial();
  $('footer-second-line-enabled').checked = Boolean(draft.secondLineEnabled);
  if (!draft.links.length) {
    host.appendChild(el('div', 'footer-empty muted', '还没有 Footer 第二行链接，点击下方按钮添加。'));
    updateActionButtons();
    return;
  }
  draft.links.forEach((link, index) => {
    const item = el('div', `footer-edit-item${link.enabled ? '' : ' is-hidden-link'}`);
    const head = el('div', 'footer-edit-head');
    const title = el('div', 'footer-edit-title');
    title.appendChild(el('span', 'footer-link-index', String(index + 1)));
    const nameLabel = el('span', 'footer-edit-name', link.name || '未命名链接');
    title.appendChild(nameLabel);
    if (!link.enabled) title.appendChild(el('span', 'footer-hidden-badge', '已隐藏'));
    head.appendChild(title);

    const controls = el('div', 'footer-edit-controls');
    const toggleLabel = el('label', 'footer-link-toggle');
    toggleLabel.title = link.enabled ? '点击在画廊隐藏' : '点击在画廊显示';
    const toggle = document.createElement('input');
    toggle.type = 'checkbox'; toggle.checked = link.enabled; toggle.disabled = state.busy;
    toggle.setAttribute('aria-label', `显示或隐藏 Footer 第 ${index + 1} 个链接`);
    toggle.addEventListener('change', () => { link.enabled = toggle.checked; renderFooterEditor(); });
    toggleLabel.appendChild(toggle);
    toggleLabel.appendChild(el('span', '', link.enabled ? '显示' : '隐藏'));
    controls.appendChild(toggleLabel);

    const makeButton = (text, label, locked, handler, danger = false) => {
      const button = el('button', `icon-btn${danger ? ' danger' : ''}`, text);
      button.type = 'button'; button.title = label; button.setAttribute('aria-label', label);
      button.dataset.locked = locked ? '1' : '0'; button.disabled = locked || state.busy;
      button.addEventListener('click', handler);
      return button;
    };
    controls.appendChild(makeButton('↑', `上移 Footer 第 ${index + 1} 个链接`, index === 0, () => moveFooterLink(index, -1)));
    controls.appendChild(makeButton('↓', `下移 Footer 第 ${index + 1} 个链接`, index === draft.links.length - 1, () => moveFooterLink(index, 1)));
    controls.appendChild(makeButton('✕', `删除 Footer 第 ${index + 1} 个链接`, false, () => removeFooterLink(index), true));
    head.appendChild(controls);

    const fields = el('div', 'footer-edit-fields');
    const makeField = (labelText, control) => {
      const label = el('label', 'field');
      label.appendChild(el('span', '', labelText));
      label.appendChild(control);
      return label;
    };
    const nameInput = document.createElement('input');
    nameInput.type = 'text'; nameInput.maxLength = 100; nameInput.value = link.name; nameInput.placeholder = '例如：Github';
    nameInput.autocomplete = 'off'; nameInput.disabled = state.busy;
    nameInput.addEventListener('input', () => { link.name = nameInput.value; nameLabel.textContent = link.name || '未命名链接'; });
    fields.appendChild(makeField('名称', nameInput));

    const urlInput = document.createElement('input');
    urlInput.type = 'text'; urlInput.inputMode = 'url'; urlInput.maxLength = 2048; urlInput.value = link.url;
    urlInput.placeholder = 'https://example.com/ 或 mailto:name@example.com'; urlInput.autocomplete = 'off'; urlInput.spellcheck = false;
    urlInput.disabled = state.busy;
    urlInput.addEventListener('input', () => { link.url = urlInput.value; });
    fields.appendChild(makeField('URL', urlInput));

    const iconField = el('div', 'field');
    iconField.appendChild(el('span', '', '图标（xicon）'));
    const iconButton = el('button', 'icon-select');
    iconButton.type = 'button'; iconButton.title = '选择页脚图标'; iconButton.disabled = state.busy;
    iconButton.appendChild(createFooterIconElement(link.icon));
    iconButton.appendChild(el('span', '', link.icon || 'Link'));
    iconButton.addEventListener('click', () => openIconPicker(index));
    iconField.appendChild(iconButton);
    fields.appendChild(iconField);

    item.appendChild(head);
    item.appendChild(fields);
    host.appendChild(item);
  });
  updateActionButtons();
}

function moveFooterLink(index, offset) {
  const links = state.footerDraft.links;
  const target = index + offset;
  if (target < 0 || target >= links.length) return;
  const [item] = links.splice(index, 1);
  if (item) links.splice(target, 0, item);
  renderFooterEditor();
}

function removeFooterLink(index) {
  state.footerDraft.links.splice(index, 1);
  renderFooterEditor();
}

async function loadFooterIcons() {
  if (state.iconData) return;
  try {
    const response = await fetch('../assets/icons/footer-icons.json', { cache: 'force-cache' });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const data = await response.json();
    if (!data || typeof data.icons !== 'object') throw new Error('图标数据格式无效');
    state.iconData = data;
  } catch (error) {
    console.warn('加载页脚图标库失败：', errorMessage(error));
    state.iconData = { icons: {}, aliases: {}, names: [] };
  }
}

function renderIconGrid(query) {
  const grid = $('icon-picker-grid');
  grid.textContent = '';
  const names = searchFooterIcons(state.iconData || {}, query);
  const hasIcons = state.iconData && state.iconData.names && state.iconData.names.length > 0;
  $('icon-picker-status').textContent = hasIcons
    ? `${names.length} 个图标${names.length ? ' · 点击选择' : ''}`
    : '图标库未加载，链接仍可保存，未知图标在页脚回退为 Link。';
  if (!names.length) { grid.appendChild(el('div', 'icon-picker-empty', hasIcons ? '没有匹配的图标，试试中文别名或英文名称。' : '暂无图标数据')); return; }
  const current = (state.footerDraft && state.footerDraft.links[state.iconTargetIndex]?.icon || '').replace(/^(xicon:|fa:)/i, '');
  for (const name of names) {
    const option = el('button', `icon-option${name === current ? ' selected' : ''}`);
    option.type = 'button'; option.title = name; option.setAttribute('aria-label', `选择图标 ${name}`);
    option.appendChild(createFooterIconElement(name));
    option.appendChild(el('span', '', name));
    option.addEventListener('click', () => {
      const link = state.footerDraft && state.footerDraft.links[state.iconTargetIndex];
      if (link) { link.icon = name; closeIconPicker(); renderFooterEditor(); }
    });
    grid.appendChild(option);
  }
}

function openIconPicker(index) {
  if (!state.footerDraft || !state.footerDraft.links[index]) return;
  state.iconTargetIndex = index;
  $('icon-picker-search').value = '';
  renderIconGrid('');
  $('icon-picker').hidden = false;
  $('icon-picker-search').focus();
}

function closeIconPicker() {
  $('icon-picker').hidden = true;
  state.iconTargetIndex = null;
}

function renderCovers() {
  const host = $('covers-list');
  host.textContent = '';
  if (!state.albums.length) { host.appendChild(el('p', 'muted small', '当前没有相册。上传第一张媒体后即可在这里设置封面。')); return; }
  for (const album of state.albums) {
    const label = el('label', 'cover-row');
    label.appendChild(el('span', '', album.name));
    const input = document.createElement('input');
    input.type = 'text'; input.maxLength = 2048; input.dataset.coverAlbum = album.name;
    input.value = coverForAlbum(state.config || {}, album.name);
    input.placeholder = '留空使用自动缩略图，或填 URL / 相对路径';
    label.appendChild(input);
    host.appendChild(label);
  }
}

function renderQueue() {
  const host = $('upload-queue');
  host.textContent = '';
  if (!state.queue.length) { host.appendChild(el('div', 'queue-empty', '尚未选择文件')); updateActionButtons(); return; }
  state.queue.forEach((item, index) => {
    const row = el('div', 'queue-item');
    row.appendChild(el('span', `badge ${item.kind === 'video' ? 'video' : ''}`, item.kind === 'video' ? '视频' : '图片'));
    row.appendChild(el('span', 'queue-name', item.safeName));
    row.appendChild(el('span', 'queue-meta', formatBytes(item.size)));
    const remove = el('button', 'queue-remove', '✕');
    remove.type = 'button'; remove.title = '移出上传队列'; remove.setAttribute('aria-label', `移除 ${item.safeName}`);
    remove.disabled = state.busy;
    remove.addEventListener('click', () => { state.queue.splice(index, 1); renderQueue(); });
    row.appendChild(remove);
    host.appendChild(row);
  });
  updateActionButtons();
}

function updateActionButtons() {
  $('upload-btn').disabled = state.busy || state.queue.length === 0;
  $('save-settings-btn').disabled = state.busy;
  $('setting-favicon').disabled = state.busy;
  $('refresh-btn').disabled = state.busy;
  const checked = document.querySelectorAll('#albums-library .delete-check:checked');
  $('delete-btn').disabled = state.busy || checked.length === 0;
  $('delete-btn').textContent = checked.length ? `删除所选媒体（${checked.length}）` : '删除所选媒体';
  document.querySelectorAll('.queue-remove').forEach((button) => { button.disabled = state.busy; });
  $('file-input').disabled = state.busy;
  $('footer-second-line-enabled').disabled = state.busy;
  const footerCount = state.footerDraft && state.footerDraft.links ? state.footerDraft.links.length : 0;
  $('add-footer-link').disabled = state.busy || footerCount >= MAX_FOOTER_LINKS;
  $('add-footer-link').textContent = `＋ 添加链接（${footerCount}/${MAX_FOOTER_LINKS}）`;
  document.querySelectorAll('#footer-links-manager input, #footer-links-manager button').forEach((control) => {
    control.disabled = state.busy || control.dataset.locked === '1';
  });
  document.querySelectorAll('#fonts-editor .font-control').forEach((control) => { control.disabled = state.busy; });
  const resetOrder = $('reset-album-order');
  if (resetOrder) resetOrder.disabled = state.busy;
  document.querySelectorAll('#album-order-list .order-btn').forEach((button) => {
    button.disabled = state.busy || button.dataset.locked === '1';
  });
  document.querySelectorAll('#album-order-list .album-order-item').forEach((item) => { item.draggable = !state.busy; });
  const renameConfirm = $('rename-confirm');
  if (renameConfirm) {
    renameConfirm.disabled = state.busy;
    const renameInput = $('rename-input');
    if (renameInput) renameInput.disabled = state.busy;
    const renameCancel = $('rename-cancel');
    if (renameCancel) renameCancel.disabled = state.busy;
    document.querySelectorAll('.rename-btn').forEach((button) => { button.disabled = state.busy; });
  }
  updateSelectionUI();
}

function setBusy(busy) {
  state.busy = busy;
  updateActionButtons();
}

function updateSelectionUI() {
  const boxes = Array.from(document.querySelectorAll('#albums-library .delete-check'));
  const selected = boxes.filter((box) => box.checked);
  const selectAll = $('select-all-media');
  if (selectAll) {
    selectAll.disabled = state.busy || boxes.length === 0;
    selectAll.checked = boxes.length > 0 && selected.length === boxes.length;
    selectAll.indeterminate = selected.length > 0 && selected.length < boxes.length;
  }
  const summary = $('selection-summary');
  if (summary) summary.textContent = boxes.length ? `已选 ${selected.length} / ${boxes.length} 项` : '暂无可管理的媒体';
}

function renderLibrary() {
  const host = $('albums-library');
  host.textContent = '';
  if (!state.albums.length) {
    host.appendChild(el('p', 'muted', `${REPO.branch} 分支里还没有相册媒体。`));
    updateSelectionUI();
    return;
  }
  for (const album of state.albums) {
    const details = document.createElement('details');
    details.dataset.libraryAlbum = album.name;
    const summary = el('summary', 'album-summary');
    const summaryLeft = el('div', 'album-summary-main');
    summaryLeft.appendChild(el('strong', 'album-summary-name', album.name));
    summaryLeft.appendChild(el('span', 'album-summary-count', `${album.count} 项`));
    summary.appendChild(summaryLeft);
    const renameAlbum = el('button', 'rename-btn album-rename-btn', '✎ 重命名相册');
    renameAlbum.type = 'button'; renameAlbum.title = `重命名相册 ${album.name}`;
    renameAlbum.setAttribute('aria-label', `重命名相册 ${album.name}`);
    renameAlbum.disabled = state.busy;
    renameAlbum.addEventListener('click', (event) => {
      event.preventDefault(); event.stopPropagation();
      openRenameModal({ type: 'album', album: album.name, count: album.count });
    });
    summary.appendChild(renameAlbum);
    details.appendChild(summary);
    const list = el('ul', 'media-list');
    for (const file of album.files) {
      const item = el('li', 'media-item');
      const row = el('div', 'media-row');
      const label = el('label', 'media-check-label');
      const checkbox = document.createElement('input');
      checkbox.type = 'checkbox'; checkbox.className = 'delete-check'; checkbox.value = file.path;
      checkbox.dataset.size = String(file.size || 0);
      checkbox.setAttribute('aria-label', `选择 ${album.name}/${file.name}`);
      checkbox.addEventListener('change', updateActionButtons);
      label.appendChild(checkbox);
      label.appendChild(el('span', 'badge', file.kind === 'video' ? '视频' : '图片'));
      label.appendChild(el('span', 'media-name', file.name));
      label.appendChild(el('span', 'media-size', formatBytes(file.size || 0)));
      row.appendChild(label);
      const renameFile = el('button', 'rename-btn media-rename-btn', '✎ 重命名');
      renameFile.type = 'button'; renameFile.title = `重命名 ${file.name}`;
      renameFile.setAttribute('aria-label', `重命名 ${file.name}`);
      renameFile.disabled = state.busy;
      renameFile.addEventListener('click', () => openRenameModal({ type: 'media', album: album.name, path: file.path, fileName: file.name }));
      row.appendChild(renameFile);
      item.appendChild(row);
      list.appendChild(item);
    }
    details.appendChild(list);
    host.appendChild(details);
  }
  updateSelectionUI();
}

/* ------------------------------ 重命名相册 / 媒体（单个 Git 提交，自动发布） ------------------------------ */

function setRenameError(message = '') {
  const box = $('rename-error');
  if (!box) return;
  box.hidden = !message;
  box.textContent = message;
}

function closeRenameModal() {
  if (state.busy) return;
  $('rename-modal').hidden = true;
  state.renameTarget = null;
  setRenameError('');
}

function openRenameModal(target) {
  if (state.busy || !target) return;
  state.renameTarget = target;
  setRenameError('');
  if (target.type === 'album') {
    $('rename-modal-title').textContent = '重命名相册';
    $('rename-target-desc').textContent = `将相册「${target.album}」及其中的 ${target.count} 个媒体一起改名；相册页面、封面引用与手动排序会同步更新，旧页面链接将失效。`;
    $('rename-input-label').textContent = '新的相册名称';
    $('rename-input').maxLength = 80;
    $('rename-input').value = target.album;
  } else {
    $('rename-modal-title').textContent = '重命名媒体文件';
    $('rename-target-desc').textContent = `重命名相册「${target.album}」中的文件。只修改文件名，必须保留原扩展名，扩展名不同将无法保存。`;
    $('rename-input-label').textContent = '新的文件名（含扩展名）';
    $('rename-input').maxLength = 200;
    $('rename-input').value = target.fileName;
  }
  $('rename-modal').hidden = false;
  window.requestAnimationFrame(() => { $('rename-input').focus(); $('rename-input').select(); });
}

/** 相册或文件改名时，同步迁移 config.json 中引用旧路径的封面及手动排序键。 */
async function handleRenameSubmit(event) {
  if (event) event.preventDefault();
  if (state.busy || !state.renameTarget) return;
  const target = state.renameTarget;
  const input = $('rename-input').value;
  let token; let plan; let files = []; let renames = []; let message = ''; let preferredAlbum = target.album;
  try {
    token = await getValidToken();
    if (target.type === 'album') {
      plan = planAlbumRename(target.album, input, state.tree);
      renames = plan.renames;
      const nextConfig = migrateRenamedPaths(state.config, target.album, plan.newName);
      const text = serializeGalleryConfig(nextConfig);
      if (text !== state.configText) files = [{ path: 'config.json', base64: encodeBase64Utf8(text) }];
      message = `Rename album ${target.album} to ${plan.newName} via Gallery admin`;
      preferredAlbum = plan.newName;
    } else {
      const album = state.albums.find((item) => item.name === target.album);
      const file = album && album.files.find((item) => item.path === target.path);
      if (!file) throw new Error('媒体文件已不存在，请刷新内容后重试');
      if (typeof file.sha !== 'string' || !file.sha) throw new Error('缺少文件版本信息，请刷新内容后重试');
      plan = planMediaRename(target.album, file.name, input, state.tree.filter((entry) => entry.type === 'blob').map((entry) => entry.path));
      renames = [{ from: plan.from, to: plan.to, sha: file.sha }];
      const nextConfig = migrateRenamedPaths(state.config, plan.from, plan.to);
      const text = serializeGalleryConfig(nextConfig);
      if (text !== state.configText) files = [{ path: 'config.json', base64: encodeBase64Utf8(text) }];
      message = `Rename media ${plan.from} to ${plan.to} via Gallery admin`;
    }
  } catch (error) {
    setRenameError(errorMessage(error));
    return;
  }

  setBusy(true);
  setRenameError('');
  $('rename-confirm').textContent = '正在提交…';
  try {
    const result = await publishCommit({
      token, owner: REPO.owner, repo: REPO.name, branch: REPO.branch,
      message, files, renames,
    });
    $('rename-modal').hidden = true;
    state.renameTarget = null;
    const label = target.type === 'album' ? `已将相册「${target.album}」重命名为「${plan.newName}」` : `已将「${target.fileName}」重命名为「${plan.newName}」`;
    showBanner(`✅ ${label}，提交 ${result.commitSha.slice(0, 7)}，正在自动重新发布。`, 'ok');
    await loadWorkspace(preferredAlbum);
    void watchPublish(result.commitSha);
  } catch (error) {
    setRenameError(errorMessage(error));
    if (error instanceof GitHubApiError && error.status === 401) explainFailure(error);
  } finally {
    $('rename-confirm').textContent = '确认重命名并发布';
    setBusy(false);
  }
}

/* ------------------------------------------------------------------ 文件队列与上传 */

function addFiles(fileList) {
  if (state.busy) return;
  const incoming = Array.from(fileList || []);
  if (!incoming.length) return;
  const problems = [];
  for (const file of incoming) {
    if (state.queue.length >= MAX_BATCH_FILES) { problems.push(`单次最多上传 ${MAX_BATCH_FILES} 个文件，已忽略 ${file.name}`); continue; }
    let safeName;
    try { safeName = sanitizeFileName(file.name); } catch (error) { problems.push(errorMessage(error)); continue; }
    const sizeProblem = validateFileSize(safeName, file.size);
    if (sizeProblem) { problems.push(sizeProblem); continue; }
    const queuedBytes = state.queue.reduce((sum, item) => sum + item.size, 0);
    if (queuedBytes + file.size > MAX_BATCH_BYTES) { problems.push(`本批总大小不能超过 ${formatBytes(MAX_BATCH_BYTES)}，已忽略 ${file.name}`); continue; }
    state.queue.push({ file, originalName: file.name, safeName, kind: mediaKind(safeName), size: file.size });
  }
  renderQueue();
  if (problems.length) showBanner(problems.join('；'), 'warn'); else showBanner('');
}

function fileToBase64(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const result = String(reader.result || '');
      const comma = result.indexOf(',');
      if (comma < 0) reject(new Error(`无法读取文件：${file.name}`)); else resolve(result.slice(comma + 1));
    };
    reader.onerror = () => reject(new Error(`读取文件失败：${file.name}`));
    reader.readAsDataURL(file);
  });
}

function setPublishStatus(kind, text) {
  const box = $('publish-status');
  box.className = `publish-status ${kind}`;
  box.textContent = text;
}

async function watchPublish(commitSha) {
  const seq = ++state.pollSeq;
  const token = state.token;
  setPublishStatus('publishing', `已提交到 ${REPO.branch} 分支，正在等待 GitHub Actions 开始构建…`);
  for (let attempt = 0; attempt < POLL_MAX_ATTEMPTS; attempt++) {
    if (seq !== state.pollSeq) return;
    await delay(attempt === 0 ? 1500 : POLL_INTERVAL_MS);
    if (seq !== state.pollSeq) return;
    let run;
    try { run = await findPublishRun(token, REPO.owner, REPO.name, REPO.branch, commitSha, tokenOptions()); }
    catch (error) { console.warn('查询发布状态失败：', error); continue; }
    if (!run) { continue; }
    if (run.status === 'completed') {
      if (run.conclusion === 'success') {
        setPublishStatus('success', `✅ 已发布上线\n提交 ${commitSha.slice(0, 7)} 已构建并部署完成，刷新前台画廊即可看到。`);
      } else {
        setPublishStatus('error', `❌ 发布失败（运行 #${run.id}，${run.conclusion || 'unknown'}）\n提交 ${commitSha.slice(0, 7)} 已进入 ${REPO.branch}，但 Actions 构建/部署未成功，请检查发布日志后重试。`);
      }
      return;
    }
    const label = run.status === 'in_progress' ? '正在构建并部署…' : '已排队，等待构建…';
    setPublishStatus('publishing', `⏳ ${label}\n提交 ${commitSha.slice(0, 7)} · 通常需要 1–2 分钟`);
  }
  if (seq === state.pollSeq) setPublishStatus('error', `等待发布状态超时（提交 ${commitSha.slice(0, 7)}）。提交已成功，请稍后刷新前台确认。`);
}

function explainFailure(error, progressElement) {
  if (error instanceof GitHubApiError && error.status === 401) {
    logout('GitHub 登录已过期或令牌无效，请重新登录');
  }
  if (progressElement) progressElement.textContent = `❌ ${errorMessage(error)}`;
  showBanner(errorMessage(error), 'error');
}

async function handleUpload() {
  if (state.busy) return;
  const progress = $('upload-progress');
  progress.textContent = '';
  showBanner('');
  let token;
  let album;
  try {
    token = await getValidToken();
    album = $('album-select').value === '__new__' ? sanitizeAlbumName($('new-album-name').value) : String($('album-select').value);
    if (!album || album === '__new__') throw new Error('请选择相册或填写新相册名称');
    if (!state.queue.length) throw new Error('请先选择要上传的图片或视频');
  } catch (error) { explainFailure(error, progress); return; }

  setBusy(true);
  try {
    const existing = new Set(state.tree.filter((entry) => entry.type === 'blob').map((entry) => entry.path));
    const files = [];
    for (let i = 0; i < state.queue.length; i++) {
      const item = state.queue[i];
      const safeName = sanitizeFileName(item.safeName);
      const unique = uniqueMediaPath(album, safeName, existing);
      existing.add(unique.path);
      progress.textContent = `读取本地文件 ${i + 1}/${state.queue.length}：${unique.name}`;
      const base64 = await fileToBase64(item.file);
      files.push({ path: unique.path, base64 });
    }
    progress.textContent = '正在上传到 GitHub…';
    const message = `Upload ${files.length} media file${files.length > 1 ? 's' : ''} to ${album} via Gallery admin`;
    const result = await publishCommit({
      token, owner: REPO.owner, repo: REPO.name, branch: REPO.branch, message, files,
      onProgress: (event) => { progress.textContent = event.text; },
    });
    state.queue = [];
    renderQueue();
    progress.textContent = `✅ 已提交 ${result.commitSha.slice(0, 7)}，等待自动发布`;
    showBanner(`已把 ${files.length} 个文件提交到 ${REPO.branch} 分支，正在自动构建发布。`, 'ok');
    await loadWorkspace(album);
    void watchPublish(result.commitSha);
  } catch (error) {
    explainFailure(error, progress);
  } finally { setBusy(false); }
}

/* ------------------------------------------------------------------ 自定义设置 */

function collectSettingsForm() {
  const covers = {};
  document.querySelectorAll('[data-cover-album]').forEach((input) => { covers[input.dataset.coverAlbum] = input.value; });
  return {
    title: $('setting-title').value,
    footer: $('setting-footer').value,
    footerLink: $('setting-footer-link').value,
    favicon: $('setting-favicon').value.trim(),
    startDate: $('setting-start-date').value.trim(),
    startYear: '',
    albumOrder: [...(state.albumOrderDraft || [])],
    covers,
    footerSocial: {
      secondLineEnabled: $('footer-second-line-enabled').checked,
      links: cloneFooterLinks(state.footerDraft ? state.footerDraft.links : []),
    },
    fonts: cloneSiteFonts(state.fontsDraft || defaultSiteFonts()),
  };
}

async function handleSaveSettings(event) {
  if (event) event.preventDefault();
  if (state.busy) return;
  const progress = $('settings-progress');
  progress.textContent = '';
  showBanner('');
  let token; let nextConfig; let text;
  try {
    token = await getValidToken();
    nextConfig = applyGallerySettings(state.config, collectSettingsForm());
    text = serializeGalleryConfig(nextConfig);
    if (text === state.configText) { progress.textContent = '设置没有变化'; return; }
  } catch (error) { explainFailure(error, progress); return; }

  setBusy(true);
  try {
    progress.textContent = `正在保存设置到 ${REPO.branch} 分支 config.json…`;
    const result = await publishCommit({
      token, owner: REPO.owner, repo: REPO.name, branch: REPO.branch,
      message: 'Update gallery settings via Gallery admin',
      files: [{ path: 'config.json', base64: encodeBase64Utf8(text) }],
      onProgress: (event) => { progress.textContent = event.text; },
    });
    progress.textContent = `✅ 设置已提交 ${result.commitSha.slice(0, 7)}，等待自动发布`;
    showBanner('画廊设置已保存，正在自动构建发布。', 'ok');
    await loadWorkspace();
    void watchPublish(result.commitSha);
  } catch (error) { explainFailure(error, progress); }
  finally { setBusy(false); }
}

/* ------------------------------------------------------------------ 删除媒体 */

async function handleDelete() {
  if (state.busy) return;
  const checked = Array.from(document.querySelectorAll('#albums-library .delete-check:checked'));
  if (!checked.length) return;
  const allowed = new Set(state.tree.filter((entry) => entry.type === 'blob' && mediaKind(entry.path.split('/').pop() || '')).map((entry) => entry.path));
  const paths = checked.map((box) => box.value).filter((path) => allowed.has(path));
  if (!paths.length) { showBanner('没有可删除的媒体文件', 'warn'); return; }
  const totalBytes = checked.reduce((sum, box) => sum + Number(box.dataset.size || 0), 0);
  if (!window.confirm(`确定删除所选的 ${paths.length} 个媒体吗？\n合计 ${formatBytes(totalBytes)}。\n\n删除会提交到当前内容分支并立即触发重新发布。`)) return;
  showBanner('');
  let token;
  try { token = await getValidToken(); } catch (error) { explainFailure(error); return; }
  setBusy(true);
  try {
    const result = await publishCommit({
      token, owner: REPO.owner, repo: REPO.name, branch: REPO.branch,
      message: `Delete ${paths.length} media file${paths.length > 1 ? 's' : ''} via Gallery admin`,
      deletions: paths,
      onProgress: (event) => setPublishStatus('publishing', event.text),
    });
    showBanner(`已删除 ${paths.length} 个媒体并提交 ${result.commitSha.slice(0, 7)}，正在自动重新发布。`, 'ok');
    await loadWorkspace();
    void watchPublish(result.commitSha);
  } catch (error) { explainFailure(error); }
  finally { setBusy(false); }
}

/* ------------------------------------------------------------------ 启动 */

function bindEvents() {
  $('logout-btn').addEventListener('click', () => { logout(); window.location.assign(new URL('../', window.location.href).href); });
  $('album-select').addEventListener('change', syncNewAlbumVisibility);
  $('file-input').addEventListener('change', (event) => { addFiles(event.target.files); event.target.value = ''; });
  const zone = $('drop-zone');
  ['dragenter', 'dragover'].forEach((name) => zone.addEventListener(name, (event) => { event.preventDefault(); zone.classList.add('drag-over'); }));
  ['dragleave', 'drop'].forEach((name) => zone.addEventListener(name, (event) => { event.preventDefault(); zone.classList.remove('drag-over'); }));
  zone.addEventListener('drop', (event) => { if (event.dataTransfer && event.dataTransfer.files) addFiles(event.dataTransfer.files); });
  $('upload-btn').addEventListener('click', handleUpload);
  $('settings-form').addEventListener('submit', handleSaveSettings);
  $('delete-btn').addEventListener('click', handleDelete);
  $('select-all-media').addEventListener('change', (event) => {
    if (state.busy) return;
    document.querySelectorAll('#albums-library .delete-check').forEach((box) => { box.checked = event.target.checked; });
    updateActionButtons();
  });
  $('rename-form').addEventListener('submit', handleRenameSubmit);
  $('rename-input').addEventListener('input', () => { if (!$('rename-error').hidden) setRenameError(''); });
  $('rename-cancel').addEventListener('click', closeRenameModal);
  $('rename-modal-close').addEventListener('click', closeRenameModal);
  document.querySelectorAll('[data-rename-close]').forEach((node) => node.addEventListener('click', closeRenameModal));
  $('refresh-btn').addEventListener('click', async () => {
    if (state.busy) return;
    setBusy(true);
    try { await loadWorkspace(); showBanner(`已刷新 ${REPO.branch} 分支内容`, 'info'); }
    catch (error) { explainFailure(error); } finally { setBusy(false); }
  });
  $('setting-favicon').addEventListener('input', (event) => updateFaviconPreview(event.target.value));
  $('footer-second-line-enabled').addEventListener('change', (event) => {
    state.footerDraft.secondLineEnabled = event.target.checked;
  });
  $('reset-album-order').addEventListener('click', () => {
    if (state.busy) return;
    state.albumOrderDraft = defaultAlbumOrder();
    renderAlbumOrderEditor();
  });
  $('add-footer-link').addEventListener('click', () => {
    if (state.busy || !state.footerDraft) return;
    if (state.footerDraft.links.length >= MAX_FOOTER_LINKS) return;
    state.footerDraft.links.push(createFooterLink());
    renderFooterEditor();
    const rows = document.querySelectorAll('#footer-links-manager .footer-edit-item');
    const last = rows[rows.length - 1];
    const input = last && last.querySelector('input[type="text"]');
    if (input) input.focus();
  });
  $('icon-picker-search').addEventListener('input', (event) => renderIconGrid(event.target.value));
  $('icon-picker-close').addEventListener('click', closeIconPicker);
  document.querySelectorAll('[data-icon-close]').forEach((node) => node.addEventListener('click', closeIconPicker));
  document.addEventListener('keydown', (event) => {
    if (event.key !== 'Escape') return;
    if (!$('icon-picker').hidden) closeIconPicker();
    else if (!$('rename-modal').hidden) closeRenameModal();
  });

  const tabs = Array.from(document.querySelectorAll('[data-admin-tab]'));
  tabs.forEach((button) => button.addEventListener('click', () => activateAdminTab(button.dataset.adminTab)));
  const tabsBar = document.querySelector('.admin-tabs');
  if (tabsBar) {
    tabsBar.addEventListener('keydown', (event) => {
      if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
      const index = tabs.findIndex((button) => button.dataset.adminTab === state.activeTab);
      if (index < 0) return;
      event.preventDefault();
      let next = index;
      if (event.key === 'ArrowRight') next = (index + 1) % tabs.length;
      else if (event.key === 'ArrowLeft') next = (index - 1 + tabs.length) % tabs.length;
      else if (event.key === 'Home') next = 0;
      else if (event.key === 'End') next = tabs.length - 1;
      activateAdminTab(tabs[next].dataset.adminTab, { focusTab: true });
    });
  }
  activateAdminTab(readAdminTabFromLocation(), { updateHash: false, scroll: false });
}

async function boot() {
  bindEvents();
  $('config-state').textContent = OAUTH_ENABLED ? 'GitHub 登录已配置' : 'GitHub 登录未配置';
  if (!OAUTH_ENABLED) {
    $('dashboard').hidden = true;
    $('config-warning').hidden = false;
    $('config-warning').textContent = '后台登录尚未完成配置：还需要 Gallery 专用 GitHub OAuth App 的 Client ID 与 Client Secret。请按 cloudflare-worker/gallery-oauth/README.md 完成一次性设置后重新发布。';
    return;
  }

  // 不再提供独立登录页：未登录访问 /admin/ 或点击 Footer 的 Login 都直接进入 GitHub 授权。
  let callbackError = null;
  try { await handleOAuthCallback(); }
  catch (error) { clearStoredAuth(); callbackError = error; showBanner(errorMessage(error), 'error'); }
  if (!state.token) restoreAuth();
  if (!state.token) {
    if (callbackError) return; // 回调 / 白名单失败时显示错误，避免自动重试造成循环
    $('dashboard').hidden = true;
    showBanner('正在前往 GitHub 授权…', 'info');
    loginWithGitHub();
    return;
  }

  try {
    let token = await getValidToken();
    let user;
    try { user = await fetchGitHubUser(token); }
    catch (error) {
      if (error instanceof GitHubApiError && error.status === 401 && state.refreshToken && await refreshAccessToken()) {
        token = state.token; user = await fetchGitHubUser(token);
      } else throw error;
    }
    if (!OAUTH.adminUsers.includes(user.login.toLowerCase())) { logout(`当前 GitHub 账号 @${user.login} 不是本站管理员`); return; }
    state.user = user; persistAuth(); renderUserArea();
    const scopeWarning = checkWriteScope();
    $('dashboard').hidden = false;
    setBusy(true);
    try {
      await loadFooterIcons();
      await loadWorkspace();
      if (scopeWarning) showBanner(scopeWarning, 'warn');
      else showBanner(`已登录 @${user.login}，内容来自 ${REPO.owner}/${REPO.name} 的 ${REPO.branch} 分支。`, 'info');
    }
    catch (error) { explainFailure(error); }
    finally { setBusy(false); }
  } catch (error) {
    console.warn(error);
    if (error instanceof GitHubApiError && error.status === 401) logout('GitHub 登录已过期，请重新登录');
    else { $('dashboard').hidden = true; showBanner(`读取登录状态失败：${errorMessage(error)}`, 'warn'); }
  }
}

boot();
