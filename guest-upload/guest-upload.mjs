/**
 * Gallery 免登录上传页：只调用 Cloudflare Worker 的 /guest-upload 转发接口。
 * 浏览器不持有任何 GitHub 凭据；相册开关与是否需要密码来自构建时公开配置。
 */
const cfg = window.GALLERY_GUEST_UPLOAD || {};
const albums = Array.isArray(cfg.albums) ? cfg.albums.filter((item) => item && typeof item.name === 'string') : [];
const workerUrl = String(cfg.workerUrl || '').trim().replace(/\/+$/, '');
const maxFileMB = Number(cfg.maxFileMB) > 0 ? Number(cfg.maxFileMB) : 25;
const maxBatch = Number(cfg.maxFilesPerBatch) > 0 ? Number(cfg.maxFilesPerBatch) : 10;
const maxFileBytes = maxFileMB * 1024 * 1024;
const IMAGE_EXT = new Set(['.jpg', '.jpeg', '.png', '.gif', '.bmp', '.webp', '.tiff']);
const VIDEO_EXT = new Set(['.mp4', '.avi', '.mov', '.wmv', '.flv', '.webm', '.mkv', '.m4v']);
const $ = (id) => document.getElementById(id);
const state = { album: '', files: [], busy: false, serviceReady: false };

function extOf(name) {
  const base = String(name || '').toLowerCase();
  const dot = base.lastIndexOf('.');
  return dot > 0 ? base.slice(dot) : '';
}
function kindOf(name) {
  const ext = extOf(name);
  if (IMAGE_EXT.has(ext)) return 'image';
  if (VIDEO_EXT.has(ext)) return 'video';
  return null;
}
function formatBytes(bytes) {
  if (!Number.isFinite(bytes)) return '-';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(2)} MB`;
}
function showAlert(message = '', type = 'info') {
  const box = $('guest-alert');
  if (!message) { box.hidden = true; box.textContent = ''; return; }
  box.hidden = false;
  box.className = `guest-alert${type === 'ok' ? ' is-ok' : type === 'warn' ? ' is-warn' : type === 'error' ? ' is-error' : ''}`;
  box.textContent = message;
}

function selectedAlbum() { return albums.find((item) => item.name === state.album) || null; }

function renderAlbums() {
  const host = $('album-options');
  host.textContent = '';
  for (const album of albums) {
    const label = document.createElement('label');
    label.className = 'album-option';
    const input = document.createElement('input');
    input.type = 'radio'; input.name = 'guest-album'; input.value = album.name; input.checked = album.name === state.album; input.disabled = state.busy;
    input.addEventListener('change', () => {
      if (!input.checked) return;
      state.album = album.name;
      syncPasswordRow();
      showAlert('');
    });
    const face = document.createElement('span');
    face.appendChild(document.createTextNode(album.title || album.name));
    const tag = document.createElement('small');
    if (album.passwordRequired) { tag.textContent = '需要密码'; tag.className = 'is-locked'; } else tag.textContent = '无需密码';
    face.appendChild(tag);
    label.append(input, face);
    host.appendChild(label);
  }
}

function syncPasswordRow() {
  const album = selectedAlbum();
  const row = $('password-row');
  row.hidden = !album || !album.passwordRequired;
  if (row.hidden) $('guest-password').value = '';
}

function renderFiles() {
  const host = $('guest-file-list');
  host.textContent = '';
  state.files.forEach((entry, index) => {
    const row = document.createElement('div');
    row.className = `guest-file${entry.status === 'success' ? ' is-success' : entry.status === 'error' ? ' is-error' : entry.status === 'uploading' ? ' is-uploading' : ''}`;
    const kind = document.createElement('span');
    kind.className = `file-kind${entry.kind === 'video' ? ' is-video' : ''}`;
    kind.textContent = entry.kind === 'video' ? '视频' : '图片';
    const name = document.createElement('span');
    name.className = 'guest-file-name'; name.textContent = entry.file.name;
    const size = document.createElement('span');
    size.className = 'guest-file-size'; size.textContent = formatBytes(entry.file.size);
    row.append(kind, name, size);
    if (entry.status !== 'success') {
      const remove = document.createElement('button');
      remove.type = 'button'; remove.className = 'file-remove'; remove.textContent = '✕'; remove.disabled = state.busy;
      remove.title = '移出上传列表'; remove.setAttribute('aria-label', `移除 ${entry.file.name}`);
      remove.addEventListener('click', () => { if (state.busy) return; state.files.splice(index, 1); renderFiles(); });
      row.appendChild(remove);
    }
    if (entry.status !== 'pending') {
      const status = document.createElement('span');
      status.className = 'file-status';
      status.textContent = entry.status === 'uploading' ? '正在上传…' : entry.message || '';
      row.appendChild(status);
    }
    host.appendChild(row);
  });
  updateSubmit();
}

function updateSubmit() {
  const pending = state.files.filter((entry) => entry.status !== 'success');
  const button = $('guest-submit');
  button.disabled = state.busy || !state.serviceReady || pending.length === 0 || !state.album || !albums.length;
  button.textContent = state.busy ? '正在上传…' : pending.length ? `提交上传（${pending.length}）` : '提交上传';
  $('guest-file-input').disabled = state.busy;
  $('guest-password').disabled = state.busy;
  document.querySelectorAll('#album-options input').forEach((input) => { input.disabled = state.busy; });
  $('guest-drop-zone').classList.toggle('is-disabled', state.busy);
}

function addFiles(fileList) {
  if (state.busy) return;
  const incoming = Array.from(fileList || []);
  if (!incoming.length) return;
  const problems = [];
  for (const file of incoming) {
    if (state.files.length >= maxBatch) { problems.push(`每批最多选择 ${maxBatch} 个文件，已忽略 ${file.name}`); continue; }
    if (!kindOf(file.name)) { problems.push(`${file.name} 格式不支持（不接受 SVG、网页或可执行文件）`); continue; }
    if (!file.size) { problems.push(`${file.name} 是空文件`); continue; }
    if (file.size > maxFileBytes) { problems.push(`${file.name} 超过单个文件 ${maxFileMB}MB 上限`); continue; }
    state.files.push({ file, kind: kindOf(file.name), status: 'pending', message: '' });
  }
  renderFiles();
  if (problems.length) showAlert(problems.join('；'), 'warn');
}

async function submitUploads(event) {
  if (event) event.preventDefault();
  if (state.busy) return;
  const album = selectedAlbum();
  if (!album) { showAlert('站点当前没有开放免登录上传的相册。', 'warn'); return; }
  if (!workerUrl) { showAlert('站点尚未配置上传服务地址，请联系管理员。', 'error'); return; }
  if (!state.serviceReady) { showAlert('免登录上传服务尚未启用或暂时不可用，请稍后再试或联系管理员。', 'warn'); return; }
  const password = album.passwordRequired ? $('guest-password').value : '';
  if (album.passwordRequired && !password) { showAlert('此相册需要访问密码，请先输入密码。', 'error'); $('guest-password').focus(); return; }
  const todo = state.files.filter((entry) => entry.status !== 'success');
  if (!todo.length) return;
  state.busy = true; showAlert(''); updateSubmit();
  let success = 0; let failed = 0; let fatalMessage = '';
  for (let i = 0; i < todo.length; i++) {
    const entry = todo[i];
    entry.status = 'uploading'; entry.message = '';
    renderFiles();
    $('guest-progress').textContent = `正在上传 ${i + 1} / ${todo.length}：${entry.file.name}`;
    try {
      const form = new FormData();
      form.append('album', album.name);
      if (password) form.append('password', password);
      form.append('file', entry.file, entry.file.name);
      const response = await fetch(`${workerUrl}/guest-upload`, { method: 'POST', body: form });
      let data = null;
      try { data = await response.json(); } catch { data = null; }
      if (response.ok && data && data.ok) {
        entry.status = 'success'; success += 1;
        entry.message = `✓ 已上传为 ${data.name}，页面稍后自动更新`;
      } else {
        entry.status = 'error'; failed += 1;
        entry.message = data && typeof data.error === 'string' ? data.error : `上传失败（HTTP ${response.status}）`;
        if (![400, 413, 415].includes(response.status)) { fatalMessage = entry.message; renderFiles(); break; }
      }
    } catch {
      entry.status = 'error'; failed += 1; entry.message = '无法连接上传服务，请检查网络后重试'; fatalMessage = entry.message; renderFiles(); break;
    }
    renderFiles();
  }
  state.busy = false;
  $('guest-progress').textContent = success ? `本次成功上传 ${success} 个文件${failed ? `，${failed} 个失败` : ''}` : failed ? `上传失败（${failed} 个）` : '';
  if (success) showAlert(`已成功上传 ${success} 个文件到相册「${album.title || album.name}」。GitHub Pages 通常需要 1–2 分钟重新构建，刷新画廊后即可看到。${failed ? `另有 ${failed} 个失败，可按提示重试。` : ''}`, failed ? 'warn' : 'ok');
  else if (fatalMessage) showAlert(fatalMessage, 'error');
  updateSubmit();
}

async function checkGuestService() {
  try {
    const response = await fetch(`${workerUrl}/health`, { cache: 'no-store' });
    const data = await response.json().catch(() => null);
    if (response.ok && data && data.guestUpload === true) {
      state.serviceReady = true;
      showAlert('');
      updateSubmit();
      return;
    }
    showAlert('免登录上传服务尚未启用：请联系管理员部署新版 Worker 并配置上传令牌。', 'warn');
  } catch {
    showAlert('暂时无法连接免登录上传服务，请检查网络后刷新重试。', 'error');
  }
  state.serviceReady = false;
  updateSubmit();
}

function bind() {
  $('limits-hint').textContent = `每批最多 ${maxBatch} 个文件，单个文件 ≤ ${maxFileMB}MB；支持 JPG、PNG、GIF、WebP、BMP、TIFF 与常见视频，不接受 SVG。`;
  if (!albums.length) {
    renderAlbums(); updateSubmit();
    showAlert('站点当前没有开放免登录上传的相册。管理员可在后台「站点设置 → 免登录上传」开启。', 'warn');
    return;
  }
  const requested = new URLSearchParams(window.location.search).get('album');
  state.album = albums.some((item) => item.name === requested) ? requested : albums[0].name;
  renderAlbums(); syncPasswordRow(); renderFiles();
  $('guest-file-input').addEventListener('change', (event) => { addFiles(event.target.files); event.target.value = ''; });
  const zone = $('guest-drop-zone');
  ['dragenter', 'dragover'].forEach((name) => zone.addEventListener(name, (event) => { event.preventDefault(); zone.classList.add('is-dragging'); }));
  ['dragleave', 'drop'].forEach((name) => zone.addEventListener(name, (event) => { event.preventDefault(); zone.classList.remove('is-dragging'); }));
  zone.addEventListener('drop', (event) => { if (event.dataTransfer && event.dataTransfer.files) addFiles(event.dataTransfer.files); });
  $('guest-upload-form').addEventListener('submit', submitUploads);
  if (!workerUrl) { showAlert('站点尚未配置上传服务地址，暂时无法提交。', 'error'); updateSubmit(); return; }
  void checkGuestService();
}
bind();
