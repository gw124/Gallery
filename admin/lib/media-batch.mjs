/**
 * Gallery 草稿箱的媒体批处理纯函数（浏览器与 Node 测试共用）。
 * 草稿可同时包含：重命名、跨相册移动、标记删除。确认后全部进入同一次 Git 树提交：
 * - 重命名/移动复用原 blob SHA，不下载也不重新上传媒体；
 * - 删除只在最终树中把路径置空；若该位置由同批移动/重命名覆盖，则直接写入新 blob 引用；
 * - 旧路径清理与显式删除合并去重；真实文件和草稿输出之间不允许含糊的循环覆盖。
 */
import { planMediaRename, extensionOf } from './github.mjs';

function listOf(value) {
  if (value instanceof Map) return Array.from(value.values());
  return Array.from(value || []);
}
function lower(value) { return String(value).toLowerCase(); }
function basename(path) { return String(path).split('/').pop(); }

/** Excel 风格后缀：1→A … 26→Z，27→AA…，与 IconsHub 移动同名追加策略一致。 */
export function mediaMoveSuffix(index) {
  if (!Number.isInteger(index) || index < 1) throw new Error('移动重名后缀序号无效');
  let n = index; let label = '';
  while (n > 0) { n -= 1; label = String.fromCharCode(65 + (n % 26)) + label; n = Math.floor(n / 26); }
  return label;
}

/** 校验并生成单条重命名草稿；返回 {type:'rename', album, oldName, oldPath, newName, newPath}。 */
export function planGalleryMediaRename({ album, oldName, newName, existingPaths = [], renames = [], moves = [], deletions = [] } = {}) {
  const oldPath = `${album}/${oldName}`;
  const otherOps = [...listOf(renames), ...listOf(moves)].filter((item) => item && item.oldPath !== oldPath);
  const departed = new Set(otherOps.map((item) => lower(item.oldPath)));
  const deleting = new Set(Array.from(deletions || [], lower));
  // 已标记删除的名称可以复用；另一个待重命名/移动的源名称不能抢占，避免循环覆盖。
  const available = Array.from(existingPaths || [], String).filter((path) => !deleting.has(lower(path)) && !departed.has(lower(path)));
  const result = planMediaRename(album, oldName, newName, available);
  const targetLower = lower(result.to);
  if (otherOps.some((item) => item.newPath && lower(item.newPath) === targetLower)) {
    throw new Error(`目标文件名“${result.newName}”已被另一个待重命名/移动的媒体占用，请换一个名称`);
  }
  return { type: 'rename', album, oldName: String(oldName), oldPath, newName: result.newName, newPath: result.to };
}

/**
 * 生成跨相册移动草稿（只改位置，不改内容）。同名策略与 IconsHub 相同：
 * - suffix（默认）：保留原名；重名追加 _A、_B、_C…（跳过已占用后缀）；
 * - overwrite：覆盖目标相册中真实存在的同名旧文件（忽略大小写，写入实际旧路径）；
 * - skip：遇到同名（已有媒体或草稿输出）返回 null。
 */
export function planGalleryMediaMove({ sourceAlbum, fileName, targetAlbum, existingPaths = [], renames = [], moves = [], conflictPolicy = 'suffix' } = {}) {
  const name = String(fileName);
  if (!['suffix', 'overwrite', 'skip'].includes(conflictPolicy)) throw new Error('同名处理方式无效，仅支持追加后缀、覆盖或放弃移动');
  if (sourceAlbum === targetAlbum) throw new Error(`媒体“${name}”已经在目标相册“${targetAlbum}”中`);
  const oldPath = `${sourceAlbum}/${name}`;
  const basePath = `${targetAlbum}/${name}`;
  const baseLower = lower(basePath);
  const actual = Array.from(existingPaths || [], String);
  const renameDrafts = listOf(renames);
  const moveDrafts = listOf(moves);
  const renameTargets = renameDrafts.filter((item) => item && typeof item.newPath === 'string').map((item) => item.newPath);
  const otherMoves = moveDrafts.filter((item) => item && item.oldPath !== oldPath);
  const otherMoveTargets = otherMoves.filter((item) => typeof item.newPath === 'string').map((item) => item.newPath);
  const otherSources = new Set([...renameDrafts, ...otherMoves].filter((item) => item && item.oldPath !== oldPath).map((item) => lower(item.oldPath)));
  const reservedLowers = new Set([...actual, ...renameTargets, ...otherMoveTargets].map(lower));
  const descriptor = (newPath, newName, extra = {}) => ({ type: 'move', album: sourceAlbum, targetAlbum, oldName: name, oldPath, newName, newPath, conflictPolicy, ...extra });
  const occupiedOriginal = actual.find((path) => lower(path) === baseLower);
  if (conflictPolicy === 'overwrite') {
    if (renameTargets.some((path) => lower(path) === baseLower) || otherMoveTargets.some((path) => lower(path) === baseLower)) {
      throw new Error(`“${name}”在目标相册“${targetAlbum}”的位置同时被另一条草稿写入，不能覆盖；请换目标或改用追加后缀/放弃同名`);
    }
    if (occupiedOriginal) {
      if (otherSources.has(baseLower)) throw new Error(`“${name}”在目标相册“${targetAlbum}”的同名文件也待重命名/移动，不能覆盖；请先处理该草稿或改用追加后缀`);
      const actualName = basename(occupiedOriginal);
      return descriptor(occupiedOriginal, actualName, { overwrite: true });
    }
    return descriptor(basePath, name);
  }
  if (conflictPolicy === 'skip') return reservedLowers.has(baseLower) ? null : descriptor(basePath, name);
  if (!reservedLowers.has(baseLower)) return descriptor(basePath, name);
  const ext = extensionOf(name);
  const stem = ext ? name.slice(0, -ext.length) : name;
  for (let i = 1; i < 100000; i++) {
    const candidate = `${stem}_${mediaMoveSuffix(i)}${ext}`;
    const path = `${targetAlbum}/${candidate}`;
    if (!reservedLowers.has(lower(path))) return descriptor(path, candidate);
  }
  throw new Error(`无法为“${name}”生成不重复的移动文件名`);
}

/**
 * 发布前基于当前仓库真实文件清单统一校验全部媒体草稿。
 * 返回 { operations, renameOperations, moveOperations, deletions, explicitDeletions, deletedPaths, overwrittenDeletes, renameCount, moveCount, deleteCount }。
 */
export function buildGalleryMediaPlan({ existingPaths = [], renames = [], moves = [], deletions = [] } = {}) {
  const renameDrafts = listOf(renames);
  const moveDrafts = listOf(moves);
  const deleteDrafts = Array.from(new Set(Array.from(deletions || [], String)));
  if (!renameDrafts.length && !moveDrafts.length && !deleteDrafts.length) throw new Error('没有待保存的媒体更改');
  const actual = new Set(Array.from(existingPaths || [], String));
  const deleting = new Set(deleteDrafts.map(lower));
  const seenSources = new Set();
  const allOps = [...renameDrafts, ...moveDrafts];
  const renameOperations = [];
  for (const draft of renameDrafts) {
    if (!draft || typeof draft.oldPath !== 'string' || typeof draft.newPath !== 'string' || !draft.album || !draft.oldName || !draft.newName) throw new Error('待重命名媒体草稿格式无效');
    if (seenSources.has(draft.oldPath)) throw new Error(`媒体“${draft.oldName}”重复出现在待重命名列表`);
    seenSources.add(draft.oldPath);
    if (!actual.has(draft.oldPath)) throw new Error(`待重命名媒体“${draft.oldName}”已不存在，可能被其他操作修改，请刷新内容后重试`);
    if (deleteDrafts.includes(draft.oldPath)) throw new Error(`媒体“${draft.oldName}”不能同时标记为待重命名和待删除`);
    const planned = planGalleryMediaRename({ album: draft.album, oldName: draft.oldName, newName: draft.newName, existingPaths, renames: allOps, moves: [], deletions: deleteDrafts });
    if (planned.newPath !== draft.newPath) throw new Error(`媒体“${draft.oldName}”的重命名目标已变化，请撤销该草稿后重新命名`);
    renameOperations.push(planned);
  }
  const moveOperations = [];
  for (const draft of moveDrafts) {
    if (!draft || typeof draft.oldPath !== 'string' || typeof draft.newPath !== 'string' || !draft.album || !draft.targetAlbum || !draft.oldName || !draft.newName) throw new Error('待移动媒体草稿格式无效');
    if (seenSources.has(draft.oldPath)) throw new Error(`媒体“${draft.oldName}”同时出现在重命名/移动草稿中，请撤销其中一个`);
    seenSources.add(draft.oldPath);
    if (!actual.has(draft.oldPath)) throw new Error(`待移动媒体“${draft.oldName}”已不存在，可能被其他操作修改，请刷新内容后重试`);
    if (deleteDrafts.includes(draft.oldPath)) throw new Error(`媒体“${draft.oldName}”不能同时标记为待移动和待删除`);
    const planned = planGalleryMediaMove({ sourceAlbum: draft.album, fileName: draft.oldName, targetAlbum: draft.targetAlbum, existingPaths, renames: renameDrafts, moves: moveDrafts, conflictPolicy: draft.conflictPolicy || 'suffix' });
    if (!planned || planned.newPath !== draft.newPath) throw new Error(`媒体“${draft.oldName}”的移动目标“${draft.newName}”已被占用或草稿已变化，请撤销该移动后重新选择目标相册`);
    moveOperations.push(planned);
  }
  const operations = [...renameOperations, ...moveOperations];
  for (const path of deleteDrafts) {
    if (!actual.has(path)) throw new Error(`待删除媒体“${basename(path)}”已不存在，请刷新内容后重试`);
  }
  const targets = new Set(operations.map((op) => op.newPath));
  // 任何操作的旧路径都不能同时是另一个操作的新目标；上面的规划已排除这种循环，这里再做一次整体防线。
  const operationSources = new Set(operations.map((op) => lower(op.oldPath)));
  if (operations.some((op) => operationSources.has(lower(op.newPath)))) throw new Error('草稿中存在相互覆盖的重命名/移动目标，请撤销其中一项后重试');
  const deletedPaths = deleteDrafts.filter((path) => !targets.has(path));
  const overwrittenDeletes = deleteDrafts.filter((path) => targets.has(path));
  const finalDeletions = [];
  const seenDeletes = new Set();
  const queueDelete = (path) => { if (targets.has(path) || seenDeletes.has(path)) return; seenDeletes.add(path); finalDeletions.push(path); };
  deletedPaths.forEach(queueDelete);
  operations.forEach((op) => queueDelete(op.oldPath));
  return { operations, renameOperations, moveOperations, deletions: finalDeletions, explicitDeletions: deleteDrafts, deletedPaths, overwrittenDeletes,
    renameCount: renameOperations.length, moveCount: moveOperations.length, deleteCount: deletedPaths.length };
}

export function galleryMediaBatchMessage(plan) {
  const renames = plan?.renameCount ?? plan?.renameOperations?.length ?? 0;
  const moves = plan?.moveCount ?? plan?.moveOperations?.length ?? 0;
  const deletes = plan?.deleteCount ?? plan?.deletedPaths?.length ?? 0;
  const uploads = plan?.uploadCount ?? 0;
  const parts = [];
  if (renames) parts.push(`rename ${renames} media`);
  if (moves) parts.push(`move ${moves} media`);
  if (deletes) parts.push(`delete ${deletes} media`);
  if (uploads) parts.push(`upload ${uploads} media`);
  if (!parts.length) throw new Error('没有需要提交的更改');
  return `Draft box: ${parts.join(', ')} via Gallery admin`;
}
