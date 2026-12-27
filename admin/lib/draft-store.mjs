/**
 * 全站草稿箱的本机持久化（浏览器 IndexedDB）。
 * 每个仓库/分支/登录账号独立一条记录；记录可包含 File/Blob（上传草稿），页面刷新或暂时断网后仍保留。
 * 这不是云端同步：真正的云端提交只在用户点击「统一保存并发布」并成功后发生，成功后删除本机记录。
 */
const DB_NAME = 'gallery-admin-drafts';
const DB_VERSION = 1;
const STORE_NAME = 'drafts';

function openDraftDb() {
  return new Promise((resolve, reject) => {
    if (typeof indexedDB === 'undefined') { reject(new Error('当前浏览器不支持 IndexedDB，无法自动保存本机草稿')); return; }
    let request;
    try { request = indexedDB.open(DB_NAME, DB_VERSION); } catch (error) { reject(error); return; }
    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains(STORE_NAME)) db.createObjectStore(STORE_NAME);
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error || new Error('无法打开本机草稿数据库'));
    request.onblocked = () => reject(new Error('本机草稿数据库被其它页面占用，请关闭旧的 Gallery 后台页面后重试'));
  });
}

function runTransaction(mode, operation) {
  return openDraftDb().then((db) => new Promise((resolve, reject) => {
    let transaction; let request;
    try {
      transaction = db.transaction(STORE_NAME, mode);
      request = operation(transaction.objectStore(STORE_NAME));
    } catch (error) { db.close(); reject(error); return; }
    transaction.oncomplete = () => { db.close(); resolve(request ? request.result : undefined); };
    transaction.onerror = () => { const error = transaction.error || request?.error || new Error('本机草稿存储失败'); db.close(); reject(error); };
    transaction.onabort = () => { const error = transaction.error || new Error('本机草稿写入被中止'); db.close(); reject(error); };
  }));
}

export function savePersistedDraft(scope, snapshot) { return runTransaction('readwrite', (store) => store.put(snapshot, scope)); }
export function loadPersistedDraft(scope) { return runTransaction('readonly', (store) => store.get(scope)); }
export function deletePersistedDraft(scope) { return runTransaction('readwrite', (store) => store.delete(scope)); }
