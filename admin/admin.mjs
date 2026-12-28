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
  planGalleryMediaRename,
  planGalleryMediaMove,
  buildGalleryMediaPlan,
} from './lib/media-batch.mjs';
import { savePersistedDraft, loadPersistedDraft, deletePersistedDraft } from './lib/draft-store.mjs';
import { GUEST_UPLOAD_KEY, readGuestUploadConfig, buildGuestUploadConfig } from './lib/guest-upload-settings.mjs';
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
  guestUploadDraft: new Map(),
  fontsDraft: defaultSiteFonts(),
  albumOrderDraft: [],
  albumOrderUnlisted: new Set(),
  draggingAlbum: null,
  renameTarget: null,
  mediaDraftRenames: new Map(),
  mediaDraftMoves: new Map(),
  mediaDraftDeletes: new Set(),
  albumDraftRenames: new Map(),
  libraryOpenAlbums: new Set(),
  draftUiSignature: null,
  hasRestoredDraft: false,
  lastPublished: null,
  iconData: null,
  iconTargetIndex: null,
  activeTab: 'upload',
};
let draftSaveTimer = null;
let draftSaveRevision = 0;
let draftPersistQueue = Promise.resolve();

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
  state.footerDraft = defaultFooterSocial(); state.guestUploadDraft.clear(); state.fontsDraft = defaultSiteFonts(); state.albumOrderDraft = []; state.albumOrderUnlisted = new Set(); state.draggingAlbum = null; state.iconTargetIndex = null;
  state.renameTarget = null;
  state.mediaDraftRenames.clear(); state.mediaDraftMoves.clear(); state.mediaDraftDeletes.clear(); state.albumDraftRenames.clear();
  state.libraryOpenAlbums.clear(); state.lastPublished = null; state.draftUiSignature = null; state.hasRestoredDraft = false;
  clearTimeout(draftSaveTimer); draftSaveTimer = null; draftSaveRevision += 1;
  const persistState = $('draft-persist-state'); if (persistState) { persistState.textContent = ''; persistState.className = 'draft-persist-state'; }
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

async function loadWorkspace(preferredAlbum = null) {
  const token = await getValidToken();
  const snapshot = await getBranchSnapshot(token, REPO.owner, REPO.name, REPO.branch);
  const configText = await readRepositoryFile(token, REPO.owner, REPO.name, 'config.json', REPO.branch);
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
  const previous = preferredAlbum || select.value;
  for (const album of state.albums) {
    const pendingRename = state.albumDraftRenames.get(album.name);
    const option = el('option', '', `${album.name}（${album.count}）${pendingRename ? ' · 相册待重命名' : ''}`);
    option.value = album.name;
    option.disabled = Boolean(pendingRename);
    select.appendChild(option);
  }
  const newOption = el('option', '', '＋ 新建相册…');
  newOption.value = '__new__';
  select.appendChild(newOption);
  if (previous && state.albums.some((a) => a.name === previous && !state.albumDraftRenames.has(a.name))) select.value = previous;
  else {
    const firstEnabled = state.albums.find((a) => !state.albumDraftRenames.has(a.name));
    select.value = firstEnabled ? firstEnabled.name : '__new__';
  }
  syncNewAlbumVisibility();
}

function syncNewAlbumVisibility() {
  $('new-album-row').hidden = $('album-select').value !== '__new__';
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
  // 界面只填写起始年份；旧配置的 start-date 可能带月日，只取年份显示
  const copyrightSource = String(form.startDate || '').trim();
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
  resetGuestUploadDraftFromBaseline();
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
  updateGlobalDraftUI();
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
  updateGlobalDraftUI();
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

/* ------------------------------ 免登录上传：按相册开关与可选密码 ------------------------------ */

function resetGuestUploadDraftFromBaseline() {
  const saved = readGuestUploadConfig(state.config || {});
  state.guestUploadDraft = new Map((state.albums || []).map((album) => [album.name, {
    enabled: Object.prototype.hasOwnProperty.call(saved, album.name),
    verifier: saved[album.name] || '',
    input: '',
  }]));
  renderGuestUploadEditor();
}

function isGuestUploadDraftDirty() {
  if (!state.config) return false;
  const saved = readGuestUploadConfig(state.config);
  for (const album of state.albums || []) {
    const entry = state.guestUploadDraft.get(album.name) || { enabled: false, verifier: '', input: '' };
    const existed = Object.prototype.hasOwnProperty.call(saved, album.name);
    if (Boolean(entry.enabled) !== existed) return true;
    if (!entry.enabled) continue;
    if (entry.input) return true;
    if ((entry.verifier || '') !== (saved[album.name] || '')) return true;
  }
  return false;
}

function updateGuestUploadRow(album) {
  const entry = state.guestUploadDraft.get(album) || { enabled: false, verifier: '', input: '' };
  const row = Array.from(document.querySelectorAll('#guest-upload-editor .guest-upload-row')).find((node) => node.dataset.guestAlbum === album);
  if (!row) return;
  row.classList.toggle('is-enabled', Boolean(entry.enabled));
  const badge = row.querySelector('.guest-upload-badge');
  const input = row.querySelector('.guest-upload-password');
  const clear = row.querySelector('.guest-upload-clear');
  if (!entry.enabled) {
    badge.className = 'guest-upload-badge is-off'; badge.textContent = '未启用';
  } else if (entry.input) {
    badge.className = 'guest-upload-badge is-new'; badge.textContent = '保存后启用新密码';
  } else if (entry.verifier) {
    badge.className = 'guest-upload-badge is-protected'; badge.textContent = '已设置访问密码';
  } else {
    badge.className = 'guest-upload-badge is-open'; badge.textContent = '未设置密码 · 无需密码';
  }
  input.disabled = state.busy || !entry.enabled;
  input.value = entry.input;
  input.placeholder = !entry.enabled ? '开启后可设置访问密码' : entry.verifier ? '已设置密码 · 留空保持，输入新密码可替换' : '可留空（无需密码）或输入至少 1 位密码（如 1）';
  clear.hidden = !entry.enabled || (!entry.input && !entry.verifier);
  clear.disabled = state.busy;
}

function renderGuestUploadEditor() {
  const host = $('guest-upload-editor');
  if (!host) return;
  host.textContent = '';
  if (!state.albums || !state.albums.length) {
    host.appendChild(el('p', 'muted small', '当前还没有相册。上传媒体创建相册后再来设置免登录上传。'));
    return;
  }
  for (const album of state.albums) {
    if (!state.guestUploadDraft.has(album.name)) state.guestUploadDraft.set(album.name, { enabled: false, verifier: '', input: '' });
    const entry = state.guestUploadDraft.get(album.name);
    const row = el('div', `guest-upload-row${entry.enabled ? ' is-enabled' : ''}`);
    row.dataset.guestAlbum = album.name;
    const info = el('div', 'guest-upload-info');
    info.appendChild(el('strong', 'guest-upload-name', album.name));
    info.appendChild(el('span', 'guest-upload-count', `${album.count} 个媒体`));
    const badge = el('span', 'guest-upload-badge', '未启用');
    info.appendChild(badge);
    row.appendChild(info);
    const controls = el('div', 'guest-upload-controls');
    const toggleLabel = el('label', 'guest-upload-toggle');
    const toggle = document.createElement('input');
    toggle.type = 'checkbox'; toggle.checked = Boolean(entry.enabled); toggle.disabled = state.busy;
    toggle.setAttribute('aria-label', `允许免登录上传到相册 ${album.name}`);
    toggle.addEventListener('change', () => {
      entry.enabled = toggle.checked;
      updateGuestUploadRow(album.name);
      updateGlobalDraftUI();
    });
    toggleLabel.append(toggle, el('span', '', '允许免登录上传'));
    controls.appendChild(toggleLabel);
    const password = document.createElement('input');
    password.type = 'password'; password.className = 'guest-upload-password'; password.maxLength = 128;
    password.autocomplete = 'new-password'; password.spellcheck = false; password.setAttribute('aria-label', `相册 ${album.name} 的免登录上传密码`);
    password.addEventListener('input', () => {
      entry.input = password.value;
      updateGuestUploadRow(album.name);
      updateGlobalDraftUI();
    });
    controls.appendChild(password);
    const clear = el('button', 'btn btn-secondary btn-small guest-upload-clear', '清除密码');
    clear.type = 'button'; clear.title = '留空并清除已有密码：保存后此相册无需密码即可上传';
    clear.addEventListener('click', () => {
      entry.input = ''; entry.verifier = '';
      updateGuestUploadRow(album.name);
      updateGlobalDraftUI();
    });
    controls.appendChild(clear);
    row.appendChild(controls);
    host.appendChild(row);
    updateGuestUploadRow(album.name);
  }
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

function queueItemAlbum(item) {
  return typeof item.album === 'string' && item.album ? item.album : $('album-select').value;
}

function renderQueue() {
  const host = $('upload-queue');
  host.textContent = '';
  if (!state.queue.length) {
    host.appendChild(el('div', 'queue-empty', state.lastPublished && state.lastPublished.uploads ? '上传队列已清空' : '尚未选择媒体文件'));
    if (state.lastPublished && state.lastPublished.uploads) {
      const result = el('div', 'queue-result');
      result.appendChild(el('strong', 'queue-result-title', `本次已上传到 GitHub（${state.lastPublished.uploads} 个文件）`));
      const uploadedAlbums = Array.isArray(state.lastPublished.uploadAlbums) ? state.lastPublished.uploadAlbums : state.lastPublished.uploadAlbum ? [state.lastPublished.uploadAlbum] : [];
      if (uploadedAlbums.length) result.appendChild(el('div', 'queue-category', `目标相册：${uploadedAlbums.join('、')}`));
      host.appendChild(result);
    }
    updateActionButtons();
    return;
  }
  const newAlbumName = $('new-album-name') ? $('new-album-name').value.trim() : '';
  state.queue.forEach((item, index) => {
    if (!item.album) item.album = $('album-select').value || '__new__';
    const row = el('div', 'queue-item');
    row.appendChild(el('span', `badge ${item.kind === 'video' ? 'video' : ''}`, item.kind === 'video' ? '视频' : '图片'));
    const main = el('div', 'queue-main');
    main.appendChild(el('span', 'queue-name', item.safeName));
    main.appendChild(el('span', 'queue-meta', formatBytes(item.size)));
    const destination = el('label', 'queue-destination');
    destination.appendChild(el('span', 'queue-destination-label', '上传到'));
    const select = document.createElement('select');
    select.className = 'queue-album-select'; select.disabled = state.busy;
    select.setAttribute('aria-label', `${item.safeName} 的上传目标相册`);
    for (const album of state.albums) {
      if (state.albumDraftRenames.has(album.name)) continue;
      const option = el('option', '', album.name); option.value = album.name; select.appendChild(option);
    }
    const newOption = el('option', '', newAlbumName ? `＋ 新相册：${newAlbumName}` : '＋ 新建相册（使用上方名称）');
    newOption.value = '__new__'; select.appendChild(newOption);
    if (!Array.from(select.options).some((option) => option.value === item.album)) item.album = state.albums.some((album) => !state.albumDraftRenames.has(album.name)) ? state.albums.find((album) => !state.albumDraftRenames.has(album.name)).name : '__new__';
    select.value = item.album;
    select.title = item.album === '__new__' ? '上传时创建新相册；名称取上方“新相册名称”' : `此文件将上传到相册：${item.album}`;
    select.addEventListener('change', () => {
      item.album = select.value;
      if (item.album === '__new__' && $('album-select').value !== '__new__') { $('album-select').value = '__new__'; syncNewAlbumVisibility(); }
      renderQueue();
      setDraftStatus(`已把“${item.safeName}”的目标相册设为 ${item.album === '__new__' ? `新相册“${$('new-album-name').value.trim() || '未命名'}”` : `“${item.album}”`}；其它文件的目标不变。`, '');
    });
    destination.appendChild(select);
    main.appendChild(destination);
    row.appendChild(main);
    const remove = el('button', 'queue-remove', '✕');
    remove.type = 'button'; remove.title = '移出上传草稿'; remove.setAttribute('aria-label', `移除 ${item.safeName}`);
    remove.disabled = state.busy;
    remove.addEventListener('click', () => {
      state.queue.splice(index, 1);
      if ($('draft-status').textContent) setDraftStatus(`已从上传草稿移除“${item.safeName}”。`, '');
      renderQueue();
    });
    row.appendChild(remove);
    host.appendChild(row);
  });
  updateActionButtons();
}

function updateActionButtons() {
  const uploadBtn = $('upload-btn');
  if (uploadBtn) {
    uploadBtn.disabled = state.busy || state.queue.length === 0;
    uploadBtn.textContent = state.queue.length ? `查看草稿箱（${state.queue.length}）` : '添加文件后自动进入草稿箱';
  }
  $('setting-favicon').disabled = state.busy;
  $('refresh-btn').disabled = state.busy;
  const checked = document.querySelectorAll('#albums-library .delete-check:checked');
  $('delete-btn').disabled = state.busy || checked.length === 0;
  $('delete-btn').textContent = checked.length ? `标记删除（${checked.length}）` : '标记删除所选';
  $('delete-btn').title = '只加入待保存草稿，不会立即推送；最后在草稿箱统一保存并发布';
  document.querySelectorAll('.queue-remove').forEach((button) => { button.disabled = state.busy; });
  $('file-input').disabled = state.busy;
  $('album-select').disabled = state.busy;
  $('footer-second-line-enabled').disabled = state.busy;
  const footerCount = state.footerDraft && state.footerDraft.links ? state.footerDraft.links.length : 0;
  $('add-footer-link').disabled = state.busy || footerCount >= MAX_FOOTER_LINKS;
  $('add-footer-link').textContent = `＋ 添加链接（${footerCount}/${MAX_FOOTER_LINKS}）`;
  document.querySelectorAll('#footer-links-manager input, #footer-links-manager button').forEach((control) => {
    control.disabled = state.busy || control.dataset.locked === '1';
  });
  document.querySelectorAll('#fonts-editor .font-control').forEach((control) => { control.disabled = state.busy; });
  document.querySelectorAll('#guest-upload-editor .guest-upload-toggle input').forEach((control) => { control.disabled = state.busy; });
  (state.albums || []).forEach((album) => updateGuestUploadRow(album.name));
  const resetOrder = $('reset-album-order');
  if (resetOrder) resetOrder.disabled = state.busy;
  document.querySelectorAll('#album-order-list .order-btn').forEach((button) => {
    button.disabled = state.busy || button.dataset.locked === '1';
  });
  document.querySelectorAll('#album-order-list .album-order-item').forEach((item) => { item.draggable = !state.busy; });
  document.querySelectorAll('.rename-btn, .media-draft-undo').forEach((button) => { button.disabled = state.busy; });
  const renameConfirm = $('rename-confirm');
  if (renameConfirm) {
    renameConfirm.disabled = state.busy;
    const renameInput = $('rename-input');
    if (renameInput) renameInput.disabled = state.busy;
    const renameCancel = $('rename-cancel');
    if (renameCancel) renameCancel.disabled = state.busy;
  }
  const moveTarget = $('library-move-target');
  const moveBtn = $('move-media-btn');
  if (moveTarget) moveTarget.disabled = state.busy || moveTarget.options.length === 0;
  if (moveBtn) {
    const count = document.querySelectorAll('#albums-library .delete-check:checked').length;
    moveBtn.disabled = state.busy || count === 0 || !moveTarget || !moveTarget.value;
    moveBtn.textContent = count ? `移动所选（${count}）` : '批量移动';
    moveBtn.title = '把勾选的媒体加入待移动草稿；最后在草稿箱统一保存并发布';
  }
  const conflict = $('library-move-conflict');
  if (conflict) conflict.disabled = state.busy || !moveTarget || moveTarget.options.length === 0;
  updateSelectionUI();
  updateGlobalDraftUI();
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
  if (summary) summary.textContent = boxes.length ? `已选 ${selected.length} / ${boxes.length} 项` : '暂无可选择的媒体';
}

function renderMoveTargetOptions(preferredAlbum) {
  const select = $('library-move-target');
  if (!select) return;
  const previous = preferredAlbum !== undefined ? preferredAlbum : select.value;
  const names = state.albums.map((album) => album.name).filter((name) => !state.albumDraftRenames.has(name));
  select.textContent = '';
  for (const name of names) {
    const option = el('option', '', albumDisplayName(name));
    option.value = name;
    select.appendChild(option);
  }
  if (!names.length) {
    const option = el('option', '', '暂无可移动到的相册');
    option.value = '';
    select.appendChild(option);
    return;
  }
  select.value = previous && names.includes(previous) ? previous : names[0];
}

function normalizeMediaMoveDrafts() {
  if (!state.mediaDraftMoves.size) return;
  const existingPaths = state.tree.filter((entry) => entry.type === 'blob').map((entry) => entry.path);
  const normalized = new Map();
  for (const draft of state.mediaDraftMoves.values()) {
    try {
      const planned = planGalleryMediaMove({
        sourceAlbum: draft.album, fileName: draft.oldName, targetAlbum: draft.targetAlbum, existingPaths,
        renames: state.mediaDraftRenames, moves: normalized.values(), conflictPolicy: draft.conflictPolicy || 'suffix',
      });
      if (planned) normalized.set(planned.oldPath, planned);
    } catch { /* 冲突策略已无法满足的移动草稿由调用方提示并丢弃 */ }
  }
  state.mediaDraftMoves = normalized;
}

function renderLibrary() {
  renderMoveTargetOptions();
  const host = $('albums-library');
  host.textContent = '';
  if (!state.albums.length) {
    host.appendChild(el('p', 'muted', `${REPO.branch} 分支里还没有相册媒体。`));
    updateActionButtons();
    return;
  }
  for (const album of state.albums) {
    const details = document.createElement('details');
    details.dataset.libraryAlbum = album.name;
    details.open = state.libraryOpenAlbums.has(album.name);
    details.addEventListener('toggle', () => {
      if (details.open) state.libraryOpenAlbums.add(album.name);
      else state.libraryOpenAlbums.delete(album.name);
    });
    const albumRename = state.albumDraftRenames.get(album.name);
    const summary = el('summary', 'album-summary');
    const summaryLeft = el('div', 'album-summary-main');
    summaryLeft.appendChild(el('strong', 'album-summary-name', albumRename ? albumRename.newName : album.name));
    summaryLeft.appendChild(el('span', 'album-summary-count', `${album.count} 项`));
    if (albumRename) {
      const badge = el('span', 'media-draft-badge is-album', `相册待重命名 · 原 ${album.name}`);
      badge.title = '仅记入本机草稿；发布时会整体移动该相册的全部媒体并同步封面配置';
      summaryLeft.appendChild(badge);
    }
    summary.appendChild(summaryLeft);
    const albumActions = el('div', 'album-summary-actions');
    if (albumRename) {
      const undo = el('button', 'rename-btn album-undo-btn', '撤销重命名');
      undo.type = 'button'; undo.disabled = state.busy; undo.title = `撤销相册 ${album.name} → ${albumRename.newName} 的草稿`;
      undo.addEventListener('click', (event) => {
        event.preventDefault(); event.stopPropagation();
        showBanner(''); state.albumDraftRenames.delete(album.name);
        renderAlbumSelect($('album-select').value);
        renderLibrary();
        setDraftStatus(`已撤销相册“${album.name}”的重命名草稿。`, '');
      });
      albumActions.appendChild(undo);
    }
    const renameAlbum = el('button', 'rename-btn album-rename-btn', albumRename ? '修改名称' : '✎ 重命名相册');
    renameAlbum.type = 'button'; renameAlbum.title = albumRename ? `修改相册 ${album.name} 的重命名草稿` : `重命名相册 ${album.name}`;
    renameAlbum.setAttribute('aria-label', renameAlbum.title); renameAlbum.disabled = state.busy;
    renameAlbum.addEventListener('click', (event) => {
      event.preventDefault(); event.stopPropagation();
      openRenameModal({ type: 'album', album: album.name, count: album.count });
    });
    albumActions.appendChild(renameAlbum);
    summary.appendChild(albumActions);
    details.appendChild(summary);
    const list = el('ul', 'media-list');
    for (const file of album.files) {
      const item = el('li', 'media-item');
      item.dataset.mediaPath = file.path;
      const rename = state.mediaDraftRenames.get(file.path);
      const pendingMove = state.mediaDraftMoves.get(file.path);
      const pendingDelete = state.mediaDraftDeletes.has(file.path);
      const row = el('div', `media-row${pendingMove ? ' is-moving' : ''}${pendingDelete ? ' is-deleting' : ''}${rename && !pendingDelete && !pendingMove ? ' has-rename-draft' : ''}`);
      if (pendingMove) {
        const label = el('div', 'media-check-label media-moving-label');
        const top = el('div', 'media-moving-top');
        top.appendChild(el('span', 'badge', file.kind === 'video' ? '视频' : '图片'));
        top.appendChild(el('span', 'media-name', file.name));
        const overwrite = Boolean(pendingMove.overwrite);
        const renamed = pendingMove.newName !== pendingMove.oldName;
        top.appendChild(el('span', `media-draft-badge is-move${overwrite ? ' is-overwrite' : ''}`, overwrite ? '待移动 · 覆盖' : renamed ? '待移动 · 自动改名' : '待移动'));
        top.appendChild(el('span', 'media-size', formatBytes(file.size || 0)));
        const dest = el('span', `media-move-destination${overwrite ? ' is-overwrite' : ''}`, `→ ${albumDisplayName(pendingMove.targetAlbum)}${renamed || overwrite ? ` / ${pendingMove.newName}` : ''}${overwrite ? '（覆盖目标同名文件）' : ''}`);
        dest.title = overwrite ? `将覆盖 ${pendingMove.targetAlbum}/${pendingMove.newName}` : `待移动到 ${pendingMove.targetAlbum}${renamed ? `，同名自动保存为 ${pendingMove.newName}` : ''}`;
        label.append(top, dest); row.appendChild(label);
        const undo = el('button', 'media-draft-undo', '撤销'); undo.type = 'button'; undo.disabled = state.busy;
        undo.title = `撤销移动 ${file.name}`; undo.setAttribute('aria-label', `撤销移动 ${file.name}`);
        undo.addEventListener('click', () => { showBanner(''); state.mediaDraftMoves.delete(file.path); normalizeMediaMoveDrafts(); renderLibrary(); setDraftStatus(`已撤销“${file.name}”的移动草稿。`, ''); });
        row.appendChild(undo);
      } else if (pendingDelete) {
        const label = el('div', 'media-check-label media-deleting-label');
        label.appendChild(el('span', 'badge', file.kind === 'video' ? '视频' : '图片'));
        label.appendChild(el('span', 'media-name', file.name));
        const coveringRename = Array.from(state.mediaDraftRenames.values()).find((draft) => draft.newPath === file.path);
        label.appendChild(el('span', `media-draft-badge is-delete${coveringRename ? ' is-covered' : ''}`, coveringRename ? '先删除 · 后重命名' : '待删除'));
        if (coveringRename) label.title = `发布时将直接用“${coveringRename.newName}”的新名称写入该位置`;
        label.appendChild(el('span', 'media-size', formatBytes(file.size || 0)));
        row.appendChild(label);
        if (!coveringRename) {
          const undo = el('button', 'media-draft-undo', '撤销'); undo.type = 'button'; undo.disabled = state.busy;
          undo.title = `撤销删除 ${file.name}`; undo.setAttribute('aria-label', `撤销删除 ${file.name}`);
          undo.addEventListener('click', () => { showBanner(''); state.mediaDraftDeletes.delete(file.path); normalizeMediaMoveDrafts(); renderLibrary(); setDraftStatus(`已撤销删除“${file.name}”。`, ''); });
          row.appendChild(undo);
        }
      } else {
        const label = el('label', 'media-check-label');
        if (!albumRename) {
          const checkbox = document.createElement('input');
          checkbox.type = 'checkbox'; checkbox.className = 'delete-check'; checkbox.value = file.path;
          checkbox.dataset.size = String(file.size || 0);
          checkbox.setAttribute('aria-label', `选择 ${album.name}/${file.name}`);
          checkbox.addEventListener('change', updateActionButtons);
          label.appendChild(checkbox);
        }
        label.appendChild(el('span', 'badge', file.kind === 'video' ? '视频' : '图片'));
        if (rename) {
          const diff = el('span', 'media-name-diff');
          diff.appendChild(el('span', 'media-name-old', file.name));
          diff.appendChild(el('span', 'media-rename-arrow', '→'));
          diff.appendChild(el('span', 'media-name is-pending-new', rename.newName));
          label.appendChild(diff);
          label.appendChild(el('span', 'media-draft-badge', '待重命名'));
        } else {
          label.appendChild(el('span', 'media-name', file.name));
        }
        label.appendChild(el('span', 'media-size', formatBytes(file.size || 0)));
        row.appendChild(label);
        if (pendingMove || pendingDelete) row.appendChild(el('span'));
        else {
          const renameFile = el('button', 'rename-btn media-rename-btn', rename ? '修改' : '✎ 重命名');
          renameFile.type = 'button'; renameFile.title = albumRename ? '相册正在重命名草稿中，暂不能单独改名' : `重命名 ${file.name}`;
          renameFile.setAttribute('aria-label', renameFile.title); renameFile.disabled = state.busy || Boolean(albumRename);
          renameFile.addEventListener('click', () => openRenameModal({ type: 'media', album: album.name, path: file.path, fileName: file.name }));
          row.appendChild(renameFile);
        }
        if (rename) {
          const undo = el('button', 'media-draft-undo', '撤销'); undo.type = 'button'; undo.disabled = state.busy;
          undo.title = `撤销重命名 ${file.name} → ${rename.newName}`; undo.setAttribute('aria-label', `撤销重命名 ${file.name}`);
          undo.addEventListener('click', () => { showBanner(''); state.mediaDraftRenames.delete(file.path); if (state.renameTarget && state.renameTarget.path === file.path) state.renameTarget = null; normalizeMediaMoveDrafts(); renderLibrary(); setDraftStatus(`已撤销“${file.name}”的重命名草稿。`, ''); });
          row.appendChild(undo);
        }
      }
      item.appendChild(row);
      list.appendChild(item);
    }
    details.appendChild(list);
    host.appendChild(details);
  }
  updateActionButtons();
}

/* ------------------------------ 重命名相册 / 媒体（记入草稿，不立即推送） ------------------------------ */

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

function albumHasPendingMediaChanges(albumName) {
  const prefix = `${albumName}/`;
  if (Array.from(state.mediaDraftDeletes).some((path) => path.startsWith(prefix))) return true;
  if (Array.from(state.mediaDraftRenames.values()).some((draft) => draft.oldPath.startsWith(prefix))) return true;
  return Array.from(state.mediaDraftMoves.values()).some((draft) => draft.oldPath.startsWith(prefix) || draft.targetAlbum === albumName);
}

function openRenameModal(target) {
  if (state.busy || !target) return;
  if (target.type === 'album' && albumHasPendingMediaChanges(target.album)) {
    const message = `相册“${target.album}”内还有重命名、移动或删除草稿。请先撤销这些媒体草稿，再重命名整个相册。`;
    setDraftStatus(message, 'error'); showBanner(message, 'warn'); return;
  }
  if (target.type === 'album' && state.queue.some((item) => queueItemAlbum(item) === target.album)) {
    const message = `上传草稿中还文件指向相册“${target.album}”。请先把它们改选其它相册或移出上传草稿，再重命名该相册。`;
    setDraftStatus(message, 'error'); showBanner(message, 'warn'); return;
  }
  state.renameTarget = target;
  setRenameError('');
  if (target.type === 'album') {
    const pending = state.albumDraftRenames.get(target.album);
    $('rename-modal-title').textContent = pending ? '修改相册重命名草稿' : '重命名相册 · 加入草稿';
    $('rename-target-desc').textContent = `将把相册「${target.album}」及其中的 ${target.count} 个媒体整体改名。只记入本机草稿，不会立即推送；统一发布时会同步迁移封面引用与手动排序，旧页面链接将失效。`;
    $('rename-input-label').textContent = '新的相册名称';
    $('rename-input').maxLength = 80;
    $('rename-input').value = pending ? pending.newName : target.album;
  } else {
    const album = state.albums.find((item) => item.name === target.album);
    const file = album && album.files.find((item) => item.path === target.path);
    if (!file) { setDraftStatus('媒体已不存在，请刷新内容。', 'error'); return; }
    if (state.mediaDraftMoves.has(file.path) || state.mediaDraftDeletes.has(file.path)) { setDraftStatus('该媒体已有移动或删除草稿，请先撤销后再重命名。', 'error'); return; }
    if (state.albumDraftRenames.has(target.album)) { setDraftStatus('所在相册正在重命名草稿中，请先撤销相册重命名。', 'error'); return; }
    const pending = state.mediaDraftRenames.get(file.path);
    $('rename-modal-title').textContent = pending ? '修改媒体重命名草稿' : '重命名媒体 · 加入草稿';
    $('rename-target-desc').textContent = `重命名相册「${target.album}」中的文件。只修改文件名并保留原扩展名，输入原文件名再确定可撤销草稿；点击确定不会立即推送。`;
    $('rename-input-label').textContent = '新的文件名（含扩展名）';
    $('rename-input').maxLength = 200;
    $('rename-input').value = pending ? pending.newName : target.fileName;
  }
  $('rename-modal').hidden = false;
  window.requestAnimationFrame(() => { $('rename-input').focus(); $('rename-input').select(); });
}

function handleRenameSubmit(event) {
  if (event) event.preventDefault();
  if (state.busy || !state.renameTarget) return;
  const target = state.renameTarget;
  const raw = $('rename-input').value;
  if (target.type === 'album') {
    const old = target.album;
    const pending = state.albumDraftRenames.get(old);
    let safe;
    try { safe = sanitizeAlbumName(raw); } catch (error) { setRenameError(errorMessage(error)); return; }
    if (safe === old && pending) {
      showBanner(''); state.albumDraftRenames.delete(old);
      closeRenameModal(); renderAlbumSelect($('album-select').value); renderLibrary();
      setDraftStatus(`已撤销相册“${old}”的重命名草稿。`, ''); return;
    }
    try {
      if (Array.from(state.albumDraftRenames.values()).some((draft) => draft.oldName !== old && draft.newName.toLowerCase() === safe.toLowerCase())) throw new Error(`目标相册名“${safe}”已被另一个待重命名的相册草稿使用`);
      const planned = planAlbumRename(old, safe, state.tree);
      state.albumDraftRenames.set(old, { oldName: old, newName: planned.newName });
    } catch (error) { setRenameError(errorMessage(error)); return; }
    showBanner(''); closeRenameModal(); renderAlbumSelect($('album-select').value); renderLibrary();
    setDraftStatus(`已加入草稿箱：相册“${old}” → “${state.albumDraftRenames.get(old).newName}”。尚未推送，可在底部草稿箱统一保存并发布。`, ''); return;
  }
  const album = state.albums.find((item) => item.name === target.album);
  const file = album && album.files.find((item) => item.path === target.path);
  if (!file) { setRenameError('媒体已不存在，请刷新内容后重试'); return; }
  const pending = state.mediaDraftRenames.get(file.path);
  if (pending && raw.trim() === file.name) {
    showBanner(''); state.mediaDraftRenames.delete(file.path); normalizeMediaMoveDrafts(); closeRenameModal(); renderLibrary();
    setDraftStatus(`已撤销“${file.name}”的重命名草稿。`, ''); return;
  }
  let draft;
  try {
    draft = planGalleryMediaRename({
      album: album.name, oldName: file.name, newName: raw,
      existingPaths: state.tree.filter((entry) => entry.type === 'blob').map((entry) => entry.path),
      renames: state.mediaDraftRenames, moves: state.mediaDraftMoves, deletions: state.mediaDraftDeletes,
    });
  } catch (error) { setRenameError(errorMessage(error)); return; }
  state.mediaDraftRenames.set(file.path, draft);
  normalizeMediaMoveDrafts();
  showBanner(''); closeRenameModal(); renderLibrary();
  const frees = state.mediaDraftDeletes.has(draft.newPath) ? ' 目标名称已标记待删除，发布时会直接用新名称写入该位置。' : '';
  setDraftStatus(`已加入草稿箱：${file.name} → ${draft.newName}。${frees}可继续编辑其它媒体或站点设置，最后在底部统一保存并发布。`, '');
}

function addFiles(fileList) {
  if (state.busy) return;
  const incoming = Array.from(fileList || []);
  if (!incoming.length) return;
  const selectedAlbum = $('album-select').value;
  if (selectedAlbum && selectedAlbum !== '__new__' && state.albumDraftRenames.has(selectedAlbum)) {
    showBanner(`相册“${selectedAlbum}”正在重命名草稿中，请选择其它相册或撤销该草稿后再添加文件。`, 'warn'); return;
  }
  const problems = [];
  for (const file of incoming) {
    if (state.queue.length >= MAX_BATCH_FILES) { problems.push(`单次最多上传 ${MAX_BATCH_FILES} 个文件，已忽略 ${file.name}`); continue; }
    let safeName;
    try { safeName = sanitizeFileName(file.name); } catch (error) { problems.push(errorMessage(error)); continue; }
    const sizeProblem = validateFileSize(safeName, file.size);
    if (sizeProblem) { problems.push(sizeProblem); continue; }
    const queuedBytes = state.queue.reduce((sum, item) => sum + item.size, 0);
    if (queuedBytes + file.size > MAX_BATCH_BYTES) { problems.push(`本批总大小不能超过 ${formatBytes(MAX_BATCH_BYTES)}，已忽略 ${file.name}`); continue; }
    state.queue.push({ file, originalName: file.name, safeName, kind: mediaKind(safeName), size: file.size, album: selectedAlbum || '__new__' });
  }
  if (state.queue.length) state.lastPublished = null;
  renderQueue();
  if (problems.length) showBanner(problems.join('；'), 'warn'); else {
    const added = incoming.length;
    showBanner(`已把 ${added} 个文件加入上传草稿，目标为 ${selectedAlbum === '__new__' ? '新相册（使用上方填写的名称）' : `相册“${selectedAlbum}”`}；之前已加入的文件保持各自目标不变。尚未推送，最后在底部草稿箱统一保存并发布。`, 'info');
  }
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
    try { run = await findPublishRun(token, REPO.owner, REPO.name, REPO.branch, commitSha); }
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

function collectSettingsForm() {
  const covers = {};
  document.querySelectorAll('[data-cover-album]').forEach((input) => { covers[input.dataset.coverAlbum] = input.value; });
  return {
    title: $('setting-title').value,
    footer: $('setting-footer').value,
    footerLink: $('setting-footer-link').value,
    favicon: $('setting-favicon').value.trim(),
    startDate: $('setting-start-date').value.trim(),
    albumOrder: [...(state.albumOrderDraft || [])],
    covers,
    footerSocial: {
      secondLineEnabled: $('footer-second-line-enabled').checked,
      links: cloneFooterLinks(state.footerDraft ? state.footerDraft.links : []),
    },
    fonts: cloneSiteFonts(state.fontsDraft || defaultSiteFonts()),
  };
}

/* ------------------------------------------------------------------ 全站草稿箱：本机暂存，统一保存并发布 */

function setDraftStatus(message, type = '') {
  const box = $('draft-status');
  if (!box) return;
  box.textContent = message;
  box.className = type ? `muted is-${type}` : 'muted';
}

function resetMediaDrafts() {
  state.mediaDraftRenames.clear();
  state.mediaDraftMoves.clear();
  state.mediaDraftDeletes.clear();
  state.albumDraftRenames.clear();
  state.renameTarget = null;
  const modal = $('rename-modal'); if (modal) modal.hidden = true;
}

/** 站点 / 字体 / 页脚 / 相册顺序与封面是否存在语义差异；表单暂时非法也视为有草稿，由统一保存时报错。 */
function hasSettingsFormDraft() {
  if (!state.config) return false;
  try {
    if (JSON.stringify(applyGallerySettings(state.config, collectSettingsForm())) !== JSON.stringify(state.config)) return true;
  } catch { return true; }
  return isGuestUploadDraftDirty();
}

function getGlobalDraftState() {
  if (!state.config) return { ready: false, total: 0, uploads: 0, renames: 0, moves: 0, deletes: 0, albumRenames: 0, settingsDirty: false };
  const settingsDirty = hasSettingsFormDraft();
  const uploads = state.queue.length;
  const renames = state.mediaDraftRenames.size;
  const moves = state.mediaDraftMoves.size;
  const deletes = state.mediaDraftDeletes.size;
  const albumRenames = state.albumDraftRenames.size;
  return { ready: true, total: uploads + renames + moves + deletes + albumRenames + (settingsDirty ? 1 : 0), uploads, renames, moves, deletes, albumRenames, settingsDirty };
}

function updateGlobalDraftUI() {
  const publishBtn = $('publish-all-btn'); const discardBtn = $('discard-all-btn');
  if (!publishBtn || !discardBtn) return;
  const draft = getGlobalDraftState();
  const signature = draft.ready ? JSON.stringify([draft.uploads, draft.renames, draft.moves, draft.deletes, draft.albumRenames, draft.settingsDirty]) : '';
  if (state.draftUiSignature !== null && state.draftUiSignature !== signature) setDraftStatus('');
  state.draftUiSignature = signature;
  publishBtn.disabled = Boolean(state.busy) || !draft.ready || draft.total === 0;
  publishBtn.textContent = draft.total ? `统一保存并发布（${draft.total}）` : '统一保存并发布';
  discardBtn.disabled = Boolean(state.busy) || !draft.ready || (draft.total === 0 && !state.renameTarget);
  const title = $('draft-bar-title'); const hint = $('draft-bar-hint');
  if (title) title.textContent = draft.total ? `草稿箱 · ${draft.total} 项待统一发布` : '草稿箱为空';
  if (hint) {
    if (!draft.total) hint.textContent = '上传、相册重命名、媒体重命名/移动/删除，以及站点、字体、页脚设置都先记在这里，最后统一推送一次。';
    else {
      const parts = [];
      if (draft.uploads) parts.push(`待上传 ${draft.uploads} 个`);
      if (draft.albumRenames) parts.push(`待重命名相册 ${draft.albumRenames} 个`);
      if (draft.renames) parts.push(`待重命名媒体 ${draft.renames} 个`);
      if (draft.moves) parts.push(`待移动 ${draft.moves} 个`);
      if (draft.deletes) parts.push(`待删除 ${draft.deletes} 个`);
      if (draft.settingsDirty) parts.push('站点/字体/页脚/相册设置已修改');
      parts.push('尚未推送');
      hint.textContent = parts.join(' · ');
    }
  }
  scheduleDraftPersist();
}

/* ------------------------------ 草稿本机持久化（IndexedDB；刷新/暂时断网不丢，成功后删除） ------------------------------ */

function draftStorageScope() {
  if (!state.user || !state.user.login) return '';
  return `gallery-admin-draft::${REPO.owner}/${REPO.name}@${REPO.branch}::${String(state.user.login).toLowerCase()}`;
}

function setDraftPersistState(text, kind = '') {
  const box = $('draft-persist-state');
  if (!box) return;
  box.textContent = text;
  box.className = `draft-persist-state${kind ? ` is-${kind}` : ''}`;
}

function captureDraftSnapshot() {
  const draft = getGlobalDraftState();
  const scope = draftStorageScope();
  if (!draft.ready || !scope) return null;
  const form = collectSettingsForm();
  return {
    version: 1, savedAt: Date.now(), repository: `${REPO.owner}/${REPO.name}@${REPO.branch}`, user: state.user.login,
    base: { configText: state.configText, treePaths: state.tree.filter((entry) => entry.type === 'blob').map((entry) => entry.path) },
    total: draft.total, settingsDirty: draft.settingsDirty, settingsForm: draft.settingsDirty ? form : null,
    guestUploads: Array.from(state.guestUploadDraft.entries(), ([album, entry]) => ({ album, enabled: Boolean(entry.enabled), verifier: String(entry.verifier || ''), hadPendingPassword: Boolean(entry.input) })),
    albumRenames: Array.from(state.albumDraftRenames.values(), (item) => ({ ...item })),
    mediaRenames: Array.from(state.mediaDraftRenames.values(), (item) => ({ ...item })),
    mediaMoves: Array.from(state.mediaDraftMoves.values(), (item) => ({ ...item })),
    mediaDeletes: Array.from(state.mediaDraftDeletes),
    uploads: state.queue.map((item) => ({ file: item.file, originalName: item.originalName, safeName: item.safeName, kind: item.kind, size: item.size, album: item.album })),
    uploadForm: { selected: $('album-select').value || '', newName: $('new-album-name').value || '' },
  };
}

async function persistDraftRevision(revision) {
  if (revision !== draftSaveRevision) return;
  const scope = draftStorageScope();
  if (!scope) return;
  let snapshot;
  try { snapshot = captureDraftSnapshot(); }
  catch (error) { setDraftPersistState(`⚠️ 本机暂存快照失败：${errorMessage(error)}`, 'error'); return; }
  if (!snapshot) return;
  const task = draftPersistQueue.catch(() => {}).then(async () => {
    if (revision !== draftSaveRevision) return;
    try {
      if (snapshot.total === 0) await deletePersistedDraft(scope);
      else await savePersistedDraft(scope, snapshot);
      if (revision !== draftSaveRevision) return;
      if (snapshot.total === 0) setDraftPersistState('');
      else setDraftPersistState(`⌛ 已自动暂存到本机 · ${new Date().toLocaleTimeString('zh-CN', { hour12: false })}（未上云）`, 'saved');
    } catch (error) {
      if (revision === draftSaveRevision) setDraftPersistState(`⚠️ 本机自动暂存失败：${errorMessage(error)}`, 'error');
    }
  });
  draftPersistQueue = task;
  await task;
}

/** 防抖自动保存：任何页签的草稿变化约 180ms 后写入 IndexedDB。 */
function scheduleDraftPersist() {
  if (!state.config || !state.user || !state.user.login || state.busy) return;
  const revision = ++draftSaveRevision;
  clearTimeout(draftSaveTimer);
  setDraftPersistState('⌛ 正在自动暂存草稿到本机…', 'saving');
  draftSaveTimer = setTimeout(() => { draftSaveTimer = null; void persistDraftRevision(revision); }, 180);
}

async function clearPersistedDraft() {
  clearTimeout(draftSaveTimer); draftSaveTimer = null;
  ++draftSaveRevision;
  const scope = draftStorageScope();
  const task = draftPersistQueue.catch(() => {}).then(async () => { if (scope) await deletePersistedDraft(scope); });
  draftPersistQueue = task;
  try { await task; setDraftPersistState(''); }
  catch (error) { setDraftPersistState(`⚠️ 清理本机草稿记录失败：${errorMessage(error)}`, 'error'); }
}

/** 把草稿快照中的表单值放回页面（不访问网络）；用于刷新后恢复未发布设置。 */
function applySettingsFormValues(form) {
  const text = (value) => typeof value === 'string' ? value : value == null ? '' : String(value);
  $('setting-title').value = text(form.title);
  $('setting-footer').value = text(form.footer);
  $('setting-footer-link').value = text(form.footerLink);
  $('setting-favicon').value = text(form.favicon);
  updateFaviconPreview($('setting-favicon').value);
  const yearMatch = text(form.startDate).trim().match(/^(\d{4})/);
  $('setting-start-date').value = yearMatch ? yearMatch[1] : '';
  const order = Array.isArray(form.albumOrder) ? form.albumOrder : [];
  state.albumOrderDraft = mergeAlbumOrder(order, state.albums);
  const savedOrder = new Set(order);
  state.albumOrderUnlisted = new Set(savedOrder.size ? state.albumOrderDraft.filter((name) => !savedOrder.has(name)) : []);
  renderAlbumOrderEditor();
  state.fontsDraft = cloneSiteFonts(form.fonts || defaultSiteFonts());
  renderFontsEditor();
  const social = form.footerSocial && typeof form.footerSocial === 'object' ? form.footerSocial : defaultFooterSocial();
  state.footerDraft = { secondLineEnabled: social.secondLineEnabled !== false, links: cloneFooterLinks(Array.isArray(social.links) ? social.links : defaultFooterSocial().links) };
  $('footer-second-line-enabled').checked = state.footerDraft.secondLineEnabled;
  renderFooterEditor();
  resetGuestUploadDraftFromBaseline();
}

/** 登录并读取云端基线后恢复本机草稿；与最新仓库基线冲突的条目跳过并提示，不强行覆盖。 */
async function restorePersistedDraft() {
  if (state.hasRestoredDraft) return 0;
  state.hasRestoredDraft = true;
  const scope = draftStorageScope();
  if (!scope) return 0;
  let saved;
  try { await draftPersistQueue.catch(() => {}); saved = await loadPersistedDraft(scope); }
  catch (error) { console.warn('读取本机草稿失败：', error); setDraftPersistState(`⚠️ 无法读取本机草稿：${errorMessage(error)}`, 'error'); return 0; }
  if (!saved || saved.version !== 1 || typeof saved !== 'object') return 0;
  const warnings = []; let restored = false;
  const actualPaths = new Set(state.tree.filter((entry) => entry.type === 'blob').map((entry) => entry.path));
  const actualAlbums = new Set(state.albums.map((album) => album.name));
  if (saved.settingsForm && saved.base && saved.base.configText === state.configText) {
    try { applySettingsFormValues(saved.settingsForm); restored = true; }
    catch (error) { warnings.push(`站点/字体/页脚草稿恢复失败：${errorMessage(error)}`); }
  } else if (saved.settingsForm) warnings.push('站点/字体/页脚设置：云端配置已变化，旧设置草稿未恢复');
  if (Array.isArray(saved.guestUploads) && saved.settingsForm && saved.base && saved.base.configText === state.configText) {
    let pendingPassword = false;
    for (const item of saved.guestUploads) {
      if (!item || typeof item !== 'object' || typeof item.album !== 'string' || !state.guestUploadDraft.has(item.album)) continue;
      const entry = state.guestUploadDraft.get(item.album);
      entry.enabled = Boolean(item.enabled);
      entry.verifier = typeof item.verifier === 'string' ? item.verifier : '';
      entry.input = '';
      if (item.hadPendingPassword) pendingPassword = true;
    }
    renderGuestUploadEditor();
    if (isGuestUploadDraftDirty()) restored = true;
    if (pendingPassword) warnings.push('免登录上传的新密码不会自动保存到本机，请重新输入后再发布');
  }
  if (Array.isArray(saved.albumRenames)) {
    for (const item of saved.albumRenames) {
      if (!item || typeof item !== 'object' || typeof item.oldName !== 'string' || typeof item.newName !== 'string' || !actualAlbums.has(item.oldName)) continue;
      try {
        if (Array.from(state.albumDraftRenames.values()).some((draft) => draft.oldName !== item.oldName && draft.newName.toLowerCase() === item.newName.toLowerCase())) continue;
        const planned = planAlbumRename(item.oldName, item.newName, state.tree);
        state.albumDraftRenames.set(item.oldName, { oldName: item.oldName, newName: planned.newName }); restored = true;
      } catch { warnings.push(`相册重命名草稿“${item.oldName}”未恢复：目标名称已变化`); }
    }
  }
  if (Array.isArray(saved.mediaRenames)) {
    for (const item of saved.mediaRenames) {
      if (!item || typeof item !== 'object' || !actualPaths.has(item.oldPath) || typeof item.newPath !== 'string' || typeof item.newName !== 'string' || typeof item.album !== 'string' || typeof item.oldName !== 'string' || state.albumDraftRenames.has(item.album)) continue;
      state.mediaDraftRenames.set(item.oldPath, { type: 'rename', album: item.album, oldName: item.oldName, oldPath: item.oldPath, newName: item.newName, newPath: item.newPath }); restored = true;
    }
  }
  if (Array.isArray(saved.mediaDeletes)) {
    for (const path of saved.mediaDeletes) if (typeof path === 'string' && actualPaths.has(path) && !state.mediaDraftRenames.has(path) && !state.albumDraftRenames.has(path.split('/')[0])) { state.mediaDraftDeletes.add(path); restored = true; }
  }
  if (Array.isArray(saved.mediaMoves)) {
    let restoredMoves = 0;
    for (const item of saved.mediaMoves) {
      if (!item || typeof item !== 'object' || !actualPaths.has(item.oldPath) || state.mediaDraftRenames.has(item.oldPath) || state.mediaDraftDeletes.has(item.oldPath) || state.albumDraftRenames.has(item.album) || state.albumDraftRenames.has(item.targetAlbum) || typeof item.newPath !== 'string' || typeof item.targetAlbum !== 'string') continue;
      if (!['suffix', 'overwrite', 'skip'].includes(item.conflictPolicy || 'suffix')) continue;
      state.mediaDraftMoves.set(item.oldPath, { ...item }); restoredMoves += 1;
    }
    if (restoredMoves) { normalizeMediaMoveDrafts(); if (state.mediaDraftMoves.size) restored = true; }
  }
  const up = saved.uploadForm && typeof saved.uploadForm === 'object' ? saved.uploadForm : {};
  const allowedQueueAlbums = new Set(state.albums.map((album) => album.name).filter((name) => !state.albumDraftRenames.has(name)));
  const defaultQueueAlbum = up.selected === '__new__' || allowedQueueAlbums.has(up.selected) ? up.selected : (allowedQueueAlbums.values().next().value || '__new__');
  if (Array.isArray(saved.uploads)) {
    for (const item of saved.uploads) {
      if (!item || !item.file || typeof item.file.size !== 'number' || typeof item.safeName !== 'string' || !mediaKind(item.safeName)) continue;
      if (state.queue.length >= MAX_BATCH_FILES) break;
      // 兼容旧快照：没有 album 字段时归到当时默认上传相册；新快照逐文件恢复目标。
      const album = item.album === '__new__' || allowedQueueAlbums.has(item.album) ? item.album : defaultQueueAlbum;
      state.queue.push({ file: item.file, originalName: item.originalName || item.file.name || item.safeName, safeName: item.safeName, kind: mediaKind(item.safeName), size: item.size || item.file.size, album });
      restored = true;
    }
  }
  const wantedAlbum = typeof up.selected === 'string' && up.selected !== '__new__' && actualAlbums.has(up.selected) && !state.albumDraftRenames.has(up.selected) ? up.selected : null;
  renderAlbumSelect(wantedAlbum);
  if (up.selected === '__new__') { $('album-select').value = '__new__'; syncNewAlbumVisibility(); }
  $('new-album-name').value = typeof up.newName === 'string' ? up.newName : '';
  const total = restored ? getGlobalDraftState().total : 0;
  if (total > 0) {
    state.draftUiSignature = null; state.lastPublished = null; state.renameTarget = null;
    renderAlbumSelect(wantedAlbum || (up.selected === '__new__' ? '__new__' : null));
    if (up.selected === '__new__') { $('album-select').value = '__new__'; syncNewAlbumVisibility(); }
    renderQueue(); renderLibrary(); renderCovers();
    updateActionButtons();
    setDraftStatus(`已从本机浏览器恢复 ${total} 项未发布草稿，上次自动保存于 ${new Date(saved.savedAt || Date.now()).toLocaleString('zh-CN', { hour12: false })}。草稿只保存在本机，尚未上云；请点击“统一保存并发布”。`, 'success');
    setDraftPersistState('⌛ 已从本机恢复草稿（未上云）', 'saved');
    if (warnings.length) showBanner(`已恢复部分草稿；${warnings.join('；')}。`, 'warn');
    return total;
  }
  if (warnings.length) showBanner(`部分本机草稿未能恢复：${warnings.join('；')}。`, 'warn');
  return 0;
}

/* ------------------------------ 媒体草稿：重命名 / 移动 / 删除，全部可撤销 ------------------------------ */

function handleDelete() {
  if (state.busy) return;
  $('upload-progress').textContent = '';
  const checked = Array.from(document.querySelectorAll('#albums-library .delete-check:checked'));
  if (!checked.length) return;
  const allowed = new Set(state.albums.filter((album) => !state.albumDraftRenames.has(album.name)).flatMap((album) => album.files.map((file) => file.path)));
  const paths = checked.map((box) => box.value).filter((path) => allowed.has(path));
  if (!paths.length) { showBanner('没有可标记删除的媒体文件', 'warn'); return; }
  let droppedRenames = 0;
  for (const path of paths) {
    if (state.mediaDraftRenames.delete(path)) droppedRenames += 1;
    state.mediaDraftDeletes.add(path);
    if (state.renameTarget && state.renameTarget.path === path) state.renameTarget = null;
  }
  normalizeMediaMoveDrafts();
  showBanner(''); renderLibrary();
  setDraftStatus(`已标记 ${paths.length} 个媒体待删除，尚未推送。${droppedRenames ? `其中 ${droppedRenames} 个同时取消了待重命名草稿（删除优先）。` : ''}可继续移动、重命名或标记其它媒体，最后统一保存。`, '');
}

/** 将勾选媒体加入跨相册移动草稿；目标与同名策略来自内容管理工具栏，不立即推送。 */
function handleMoveSelected() {
  if (state.busy) return;
  const checked = Array.from(document.querySelectorAll('#albums-library .delete-check:checked'));
  if (!checked.length) return;
  const targetName = $('library-move-target').value;
  if (!targetName || !state.albums.some((album) => album.name === targetName) || state.albumDraftRenames.has(targetName)) { showBanner('请选择有效的目标相册', 'error'); return; }
  const conflictPolicy = $('library-move-conflict') ? $('library-move-conflict').value : 'suffix';
  const policyLabel = conflictPolicy === 'overwrite' ? '覆盖移动' : conflictPolicy === 'skip' ? '放弃同名移动' : '追加名称移动';
  const records = new Map(state.albums.flatMap((album) => album.files.map((file) => [file.path, { album, file }])));
  const existingPaths = state.tree.filter((entry) => entry.type === 'blob').map((entry) => entry.path);
  const plannedMoves = [...state.mediaDraftMoves.values()];
  const staged = []; let skipped = 0; let conflictSkipped = 0;
  try {
    for (const box of checked) {
      const record = records.get(box.value);
      if (!record) continue;
      if (state.albumDraftRenames.has(record.album.name)) throw new Error(`相册“${record.album.name}”正在重命名草稿中，暂不能移动其中的媒体`);
      if (state.mediaDraftRenames.has(record.file.path)) throw new Error(`媒体“${record.file.name}”还有待重命名草稿，请先撤销重命名再移动`);
      if (record.album.name === targetName) { skipped += 1; continue; }
      const draft = planGalleryMediaMove({ sourceAlbum: record.album.name, fileName: record.file.name, targetAlbum: targetName, existingPaths, renames: state.mediaDraftRenames, moves: plannedMoves, conflictPolicy });
      if (!draft) { if (conflictPolicy === 'skip') conflictSkipped += 1; continue; }
      plannedMoves.push(draft); staged.push(draft);
    }
  } catch (error) { showBanner(errorMessage(error), 'error'); setDraftStatus(errorMessage(error), 'error'); return; }
  if (!staged.length) {
    const targetTitle = albumDisplayName(targetName);
    const message = conflictSkipped
      ? `所选媒体在目标相册“${targetTitle}”存在同名文件，已执行“${policyLabel}”：放弃 ${conflictSkipped} 个，没有加入移动草稿。${skipped ? `另有 ${skipped} 个已经在目标相册。` : ''}`
      : `所选 ${skipped} 个媒体已经在目标相册“${targetTitle}”中，无需移动。`;
    showBanner(message, 'info'); setDraftStatus(message, ''); return;
  }
  for (const draft of staged) state.mediaDraftMoves.set(draft.oldPath, draft);
  const overwrites = staged.filter((draft) => draft.overwrite);
  const renamedDrafts = staged.filter((draft) => draft.newName !== draft.oldName && !draft.overwrite);
  const notes = [];
  if (skipped) notes.push(`${skipped} 个已在目标相册，已跳过`);
  if (conflictSkipped) notes.push(`${conflictSkipped} 个同名已放弃移动`);
  if (overwrites.length) notes.push(`${overwrites.length} 个将覆盖目标同名原文件（${overwrites.map((d) => d.newName).join('、')}）`);
  if (renamedDrafts.length) notes.push(`${renamedDrafts.length} 个同名将自动追加后缀（${renamedDrafts.map((d) => d.newName).join('、')}）`);
  const extra = notes.length ? `；${notes.join('；')}` : '';
  showBanner(`已将 ${staged.length} 个媒体加入待移动到“${albumDisplayName(targetName)}”的草稿（同名策略：${policyLabel}）${extra}。尚未推送，可在底部草稿箱统一保存并发布。`, overwrites.length ? 'warn' : 'ok');
  renderLibrary();
  setDraftStatus(`已暂存 ${staged.length} 个媒体移动到“${albumDisplayName(targetName)}”${extra}。可继续操作其它媒体或设置，最后统一发布。`, '');
}

function mediaDraftNameList(names, max = 5) {
  const shown = names.slice(0, max).join('、');
  return names.length > max ? `${shown} 等 ${names.length} 个` : shown;
}

function handleDiscardAllDrafts() {
  if (state.busy) return;
  const draft = getGlobalDraftState();
  if (!draft.total && !state.renameTarget) return;
  const lines = ['确定清空整个草稿箱吗？', ''];
  if (draft.uploads) lines.push(`• 放弃 ${draft.uploads} 个待上传媒体`);
  if (draft.albumRenames) lines.push(`• 放弃 ${draft.albumRenames} 个相册重命名草稿`);
  if (draft.renames) lines.push(`• 放弃 ${draft.renames} 个待重命名媒体草稿`);
  if (draft.moves) lines.push(`• 放弃 ${draft.moves} 个待移动媒体草稿`);
  if (draft.deletes) lines.push(`• 放弃 ${draft.deletes} 个待删除媒体草稿`);
  if (draft.settingsDirty) lines.push('• 恢复站点、字体、页脚、相册顺序与封面设置');
  lines.push('', '只会恢复本地界面，不会修改 GitHub，也不会影响已经发布的内容。');
  if (!window.confirm(lines.join('\n'))) return;
  state.queue = []; state.lastPublished = null;
  $('new-album-name').value = '';
  resetMediaDrafts();
  fillSettingsForm();
  renderAlbumSelect(); renderCovers(); renderQueue(); renderLibrary();
  showBanner(''); state.draftUiSignature = null;
  void clearPersistedDraft();
  updateActionButtons();
  setDraftStatus('草稿箱已清空，所有内容恢复为上次保存状态，本机自动保存的草稿也已删除。', '');
}

/** 草稿箱唯一出口：一次校验、一次确认、一次 publishCommit；设置、相册重命名、上传、媒体重命名/移动/删除统一提交。 */
async function handlePublishAllDrafts() {
  if (state.busy) return;
  showBanner('');
  let prepared;
  try {
    if (!state.config) throw new Error('后台配置尚未加载完成，请稍后重试');
    const before = getGlobalDraftState();
    if (!before.total) { setDraftStatus('草稿箱为空，没有需要推送的更改。', ''); return; }
    const existingPaths = state.tree.filter((entry) => entry.type === 'blob').map((entry) => entry.path);
    let mediaPlan = null;
    if (state.mediaDraftRenames.size || state.mediaDraftMoves.size || state.mediaDraftDeletes.size) {
      mediaPlan = buildGalleryMediaPlan({ existingPaths, renames: state.mediaDraftRenames, moves: state.mediaDraftMoves, deletions: state.mediaDraftDeletes });
    }
    const albumPlans = [];
    for (const draft of state.albumDraftRenames.values()) {
      if (albumHasPendingMediaChanges(draft.oldName) || state.queue.some((item) => queueItemAlbum(item) === draft.oldName)) throw new Error(`相册“${draft.oldName}”同时存在上传或媒体草稿，请先处理后再发布`);
      albumPlans.push(planAlbumRename(draft.oldName, draft.newName, state.tree));
    }
    // 每个上传草稿项保存自己的目标相册（添加文件时的默认选择）；只有目标为 __new__ 的项共用上方填写的新相册名。
    let newUploadAlbumName = null;
    const uploadTargets = new Map();
    if (state.queue.some((item) => queueItemAlbum(item) === '__new__')) {
      newUploadAlbumName = sanitizeAlbumName($('new-album-name').value);
      const lower = newUploadAlbumName.toLowerCase();
      if (state.albums.some((album) => album.name.toLowerCase() === lower)) throw new Error(`相册“${newUploadAlbumName}”已经存在，请在对应上传草稿行直接选择它`);
      if (albumPlans.some((plan) => plan.to.toLowerCase() === lower)) throw new Error(`新相册名“${newUploadAlbumName}”与待重命名的目标相册冲突，请换一个名称`);
      uploadTargets.set('__new__', newUploadAlbumName);
    }
    for (const item of state.queue) {
      const rawTarget = queueItemAlbum(item);
      if (rawTarget === '__new__') continue;
      if (!state.albums.some((album) => album.name === rawTarget)) throw new Error(`上传草稿“${item.safeName}”的目标相册“${rawTarget}”已不存在，请重新选择`);
      if (state.albumDraftRenames.has(rawTarget)) throw new Error(`相册“${rawTarget}”正在重命名草稿中，不能同时接收上传；请先撤销该相册重命名或改选其它相册`);
      uploadTargets.set(rawTarget, rawTarget);
    }
    const guestDirty = isGuestUploadDraftDirty();
    const guestEntries = state.albums.map((album) => {
      const entry = state.guestUploadDraft.get(album.name) || { enabled: false, verifier: '', input: '' };
      return { album: album.name, enabled: Boolean(entry.enabled), verifier: entry.verifier || '', newPassword: entry.input || '' };
    });
    const guestConfig = await buildGuestUploadConfig(guestEntries);
    // 先应用设置表单，再按草稿把封面引用和相册排序键迁移到新名称；内容重命名不改变媒体字节。
    let nextConfig = applyGallerySettings(state.config, collectSettingsForm());
    if (Object.keys(guestConfig).length) nextConfig[GUEST_UPLOAD_KEY] = guestConfig; else delete nextConfig[GUEST_UPLOAD_KEY];
    for (const plan of albumPlans) nextConfig = migrateRenamedPaths(nextConfig, plan.from, plan.to);
    for (const op of mediaPlan ? mediaPlan.operations : []) nextConfig = migrateRenamedPaths(nextConfig, op.oldPath, op.newPath);
    const configText = serializeGalleryConfig(nextConfig);
    const configChanged = configText !== state.configText;
    const reservedPaths = new Set(existingPaths);
    for (const plan of albumPlans) for (const rename of plan.renames) reservedPaths.add(rename.to);
    for (const op of mediaPlan ? mediaPlan.operations : []) reservedPaths.add(op.newPath);
    const plannedUploads = [];
    for (const item of state.queue) {
      const safeName = sanitizeFileName(item.safeName);
      const targetAlbum = uploadTargets.get(queueItemAlbum(item));
      if (!targetAlbum) throw new Error(`上传草稿“${item.safeName}”缺少有效的目标相册`);
      const unique = uniqueMediaPath(targetAlbum, safeName, reservedPaths);
      reservedPaths.add(unique.path);
      plannedUploads.push({ path: unique.path, name: unique.name, item, targetAlbum });
    }
    const fileByPath = new Map(state.albums.flatMap((album) => album.files.map((file) => [file.path, file])));
    const treeRenames = [];
    for (const plan of albumPlans) for (const rename of plan.renames) treeRenames.push(rename);
    for (const op of mediaPlan ? mediaPlan.operations : []) {
      const source = fileByPath.get(op.oldPath);
      if (!source || !source.sha) throw new Error(`缺少原媒体“${op.oldName}”的内容标识，请刷新内容后重试`);
      treeRenames.push({ from: op.oldPath, to: op.newPath, sha: source.sha });
    }
    if (treeRenames.length > 1000) throw new Error('单次草稿最多重命名/移动 1000 个文件，请分批发布');
    if ((configChanged ? 1 : 0) + plannedUploads.length > MAX_BATCH_FILES + 1) throw new Error(`单次最多提交 ${MAX_BATCH_FILES} 个上传媒体以及 1 份配置，请减少本批上传数量`);
    prepared = { before, mediaPlan, albumPlans, plannedUploads, uploadAlbums: Array.from(new Set(plannedUploads.map((file) => file.targetAlbum))), nextConfig, configText, configChanged, treeRenames, explicitDeletions: mediaPlan ? mediaPlan.deletedPaths : [], guestDirty, guestConfig };
  } catch (error) {
    setDraftStatus(`❌ ${errorMessage(error)}`, 'error'); showBanner(errorMessage(error), 'error'); return;
  }
  const { mediaPlan, albumPlans, plannedUploads, uploadAlbums, treeRenames, explicitDeletions } = prepared;
  const lines = ['确定把草稿箱中的全部更改统一保存并发布吗？', ''];
  if (prepared.configChanged) lines.push(`• 站点 / 字体 / 页脚 / 相册设置 → config.json（同时同步 ${treeRenames.length ? '重命名涉及的封面与排序引用' : '配置'}）`);
  if (prepared.guestDirty) {
    const enabled = Object.entries(prepared.guestConfig || {});
    lines.push(`• 免登录上传设置：${enabled.length ? enabled.map(([album, verifier]) => `${album}（${verifier ? '设置访问密码' : '无密码开放'}）`).join('、') : '全部关闭'}`);
  }
  if (albumPlans.length) lines.push(`• 重命名 ${albumPlans.length} 个相册：${mediaDraftNameList(albumPlans.map((plan) => `${plan.from} → ${plan.to}`), 4)}`);
  if (mediaPlan && mediaPlan.renameCount) lines.push(`• 重命名 ${mediaPlan.renameCount} 个媒体：${mediaDraftNameList(mediaPlan.renameOperations.map((op) => `${op.oldName} → ${op.newName}`))}`);
  if (mediaPlan && mediaPlan.moveCount) lines.push(`• 移动 ${mediaPlan.moveCount} 个媒体：${mediaDraftNameList(mediaPlan.moveOperations.map((op) => `${op.oldName} → ${op.targetAlbum}/${op.newName}${op.overwrite ? '（覆盖）' : ''}`))}`);
  if (mediaPlan && mediaPlan.deleteCount) lines.push(`• 删除 ${mediaPlan.deleteCount} 个媒体：${mediaDraftNameList(mediaPlan.deletedPaths.map((path) => path.split('/').pop()))}`);
  if (plannedUploads.length) {
    const groups = new Map();
    for (const file of plannedUploads) { if (!groups.has(file.targetAlbum)) groups.set(file.targetAlbum, []); groups.get(file.targetAlbum).push(file.name); }
    lines.push(`• 上传 ${plannedUploads.length} 个媒体：${Array.from(groups, ([album, names]) => `${album} ← ${mediaDraftNameList(names)}`).join('；')}`);
  }
  if (mediaPlan && mediaPlan.overwrittenDeletes.length) lines.push(`  （其中 ${mediaPlan.overwrittenDeletes.length} 个已标记删除的同名旧文件将由同批重命名/移动直接覆盖）`);
  lines.push('', `以上全部更改只发起一次 Git 提交到 ${REPO.branch} 分支，推送后自动重新构建发布；重命名、移动或删除前的旧链接会失效。`);
  if (!window.confirm(lines.join('\n'))) return;
  setBusy(true);
  try {
    let token;
    try { token = await getValidToken(); }
    catch (error) { explainFailure(error); setDraftStatus(`❌ ${errorMessage(error)}`, 'error'); return; }
    const files = [];
    if (prepared.configChanged) files.push({ path: 'config.json', base64: encodeBase64Utf8(prepared.configText) });
    for (let i = 0; i < plannedUploads.length; i++) {
      const file = plannedUploads[i];
      const step = `读取上传草稿 ${i + 1}/${plannedUploads.length}：${file.name} → ${file.targetAlbum}`;
      setDraftStatus(step); setPublishStatus('publishing', step);
      files.push({ path: file.path, base64: await fileToBase64(file.item.file) });
    }
    const messageParts = [];
    if (prepared.configChanged) messageParts.push('update settings');
    if (albumPlans.length) messageParts.push(`rename ${albumPlans.length} album${albumPlans.length > 1 ? 's' : ''}`);
    if (plannedUploads.length) messageParts.push(`upload ${plannedUploads.length} media`);
    if (mediaPlan && mediaPlan.renameCount) messageParts.push(`rename ${mediaPlan.renameCount} media`);
    if (mediaPlan && mediaPlan.moveCount) messageParts.push(`move ${mediaPlan.moveCount} media`);
    if (mediaPlan && mediaPlan.deleteCount) messageParts.push(`delete ${mediaPlan.deleteCount} media`);
    const message = `Draft box: ${messageParts.join(', ')} via Gallery admin`;
    const stepAll = treeRenames.length ? `正在提交草稿箱：${plannedUploads.length} 个上传、${treeRenames.length} 个重命名/移动、${explicitDeletions.length} 个删除…` : '正在一次提交草稿箱全部更改…';
    setDraftStatus(stepAll); setPublishStatus('publishing', stepAll);
    const result = await publishCommit({
      token, owner: REPO.owner, repo: REPO.name, branch: REPO.branch, message, files,
      renames: treeRenames, deletions: explicitDeletions,
      onProgress: (event) => { setPublishStatus('publishing', event.text); setDraftStatus(event.text); },
    });
    const short = result.commitSha.slice(0, 7);
    const uploadCount = plannedUploads.length; const publishedAlbums = uploadCount ? uploadAlbums.slice() : [];
    state.queue = []; state.lastPublished = uploadCount ? { uploads: uploadCount, uploadAlbums: publishedAlbums } : null;
    resetMediaDrafts(); state.draftUiSignature = null;
    await clearPersistedDraft();
    const summary = [];
    if (prepared.configChanged) summary.push('站点设置已更新');
    if (prepared.guestDirty) summary.push('免登录上传设置已更新');
    if (albumPlans.length) summary.push(`重命名相册 ${albumPlans.length} 个`);
    if (mediaPlan && mediaPlan.renameCount) summary.push(`重命名媒体 ${mediaPlan.renameCount} 个`);
    if (mediaPlan && mediaPlan.moveCount) summary.push(`移动媒体 ${mediaPlan.moveCount} 个`);
    if (mediaPlan && mediaPlan.deleteCount) summary.push(`删除媒体 ${mediaPlan.deleteCount} 个`);
    if (uploadCount) summary.push(`上传 ${uploadCount} 个媒体到 ${publishedAlbums.join('、')}`);
    setDraftStatus(`✅ 已统一提交 ${short}，等待自动发布`, 'success');
    showBanner(`已从草稿箱统一提交 ${short}：${summary.join('、') || '更改已提交'}。正在自动构建发布。`, 'ok');
    try { await loadWorkspace(publishedAlbums[0] || null); }
    catch (refreshError) { console.warn('草稿已提交但刷新内容失败：', refreshError); showBanner(`✅ 已从草稿箱提交 ${short}，但刷新后台内容失败：${errorMessage(refreshError)}。请稍后点“刷新内容”，不要重复提交。`, 'warn'); }
    void watchPublish(result.commitSha);
  } catch (error) {
    const detail = errorMessage(error); explainFailure(error);
    setDraftStatus(state.token ? `❌ ${detail}（草稿箱内容完整保留，可修正后重试）` : `❌ ${detail}`, 'error');
    updateActionButtons();
  } finally { setBusy(false); }
}

/** 刷新仓库前确认并清空本地草稿；可选清理本站旧 Service Worker/cache（如果存在）。 */
async function refreshAdminContent() {
  if (state.busy) return;
  const pending = getGlobalDraftState();
  if ((pending.total || state.renameTarget) && !window.confirm(`草稿箱还有 ${pending.total} 项未保存的更改${state.renameTarget ? '（以及正在编辑的名称）' : ''}。\n\n刷新内容会放弃整个本地草稿箱并重新读取仓库，不会推送这些草稿。确定继续刷新吗？`)) return;
  if (pending.total || state.renameTarget) {
    state.queue = []; state.lastPublished = null; resetMediaDrafts(); state.draftUiSignature = null; setDraftStatus('');
    await clearPersistedDraft();
  }
  setBusy(true);
  try { await loadWorkspace(); showBanner(`已刷新 ${REPO.branch} 分支内容`, 'info'); }
  catch (error) { explainFailure(error); } finally { setBusy(false); }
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
  $('upload-btn').addEventListener('click', () => {
    const box = $('draft-save-bar'); if (box) box.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    if (state.queue.length) setDraftStatus(`已把 ${state.queue.length} 个媒体保存在本地上传草稿中，可继续添加或切换其它页面；最后点击“统一保存并发布”。`, '');
  });
  $('settings-form').addEventListener('submit', (event) => {
    event.preventDefault(); updateGlobalDraftUI();
    setDraftStatus('表单修改已保存在本地草稿箱，请点击底部“统一保存并发布”推送全部更改。', '');
  });
  $('delete-btn').addEventListener('click', handleDelete);
  $('move-media-btn').addEventListener('click', handleMoveSelected);
  $('library-move-target').addEventListener('change', updateActionButtons);
  $('publish-all-btn').addEventListener('click', () => { void handlePublishAllDrafts(); });
  $('discard-all-btn').addEventListener('click', handleDiscardAllDrafts);
  $('dashboard').addEventListener('input', () => { if (!state.busy) updateGlobalDraftUI(); });
  $('dashboard').addEventListener('change', () => { if (!state.busy) updateGlobalDraftUI(); });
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
  $('refresh-btn').addEventListener('click', () => { void refreshAdminContent(); });
  $('setting-favicon').addEventListener('input', (event) => updateFaviconPreview(event.target.value));
  $('footer-second-line-enabled').addEventListener('change', (event) => {
    state.footerDraft.secondLineEnabled = event.target.checked;
    updateGlobalDraftUI();
  });
  $('reset-album-order').addEventListener('click', () => {
    if (state.busy) return;
    state.albumOrderDraft = defaultAlbumOrder();
    renderAlbumOrderEditor();
    updateGlobalDraftUI();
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
      const restoredDraftTotal = await restorePersistedDraft();
      if (scopeWarning) showBanner(scopeWarning, 'warn');
      else if (!restoredDraftTotal) showBanner(`已登录 @${user.login}，内容来自 ${REPO.owner}/${REPO.name} 的 ${REPO.branch} 分支。可上传、重命名、移动或删除媒体并修改设置，所有更改先进入草稿箱，统一保存后自动构建发布。`, 'info');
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
