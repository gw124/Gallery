import test from 'node:test';
import assert from 'node:assert/strict';
import {
  mediaMoveSuffix,
  planGalleryMediaRename,
  planGalleryMediaMove,
  buildGalleryMediaPlan,
  galleryMediaBatchMessage,
} from '../../admin/lib/media-batch.mjs';

test('mediaMoveSuffix 与 IconsHub 相同：A…Z、AA、AB…', () => {
  assert.equal(mediaMoveSuffix(1), 'A');
  assert.equal(mediaMoveSuffix(26), 'Z');
  assert.equal(mediaMoveSuffix(27), 'AA');
  assert.equal(mediaMoveSuffix(28), 'AB');
  assert.equal(mediaMoveSuffix(52), 'AZ');
  assert.equal(mediaMoveSuffix(53), 'BA');
  assert.throws(() => mediaMoveSuffix(0), /无效/);
});

test('媒体重命名草稿：保留扩展名、排除同名，允许复用已标记删除的目标名', () => {
  const existing = ['Avatar/goku.jpeg', 'Avatar/vegeta.jpeg', 'Avatar/old.jpeg'];
  const draft = planGalleryMediaRename({ album: 'Avatar', oldName: 'old.jpeg', newName: ' 新头像.JPEG ', existingPaths: existing });
  assert.deepEqual(draft, { type: 'rename', album: 'Avatar', oldName: 'old.jpeg', oldPath: 'Avatar/old.jpeg', newName: '新头像.jpeg', newPath: 'Avatar/新头像.jpeg' });
  assert.throws(() => planGalleryMediaRename({ album: 'Avatar', oldName: 'old.jpeg', newName: 'goku.jpeg', existingPaths: existing }), /已存在同名文件/);
  assert.throws(() => planGalleryMediaRename({ album: 'Avatar', oldName: 'old.jpeg', newName: 'x.gif', existingPaths: existing }), /扩展名需保持/);
  const reused = planGalleryMediaRename({ album: 'Avatar', oldName: 'old.jpeg', newName: 'goku.jpeg', existingPaths: existing, deletions: ['Avatar/goku.jpeg'] });
  assert.equal(reused.newPath, 'Avatar/goku.jpeg');
  const sourceBusy = planGalleryMediaRename({ album: 'Avatar', oldName: 'old.jpeg', newName: 'vegeta.jpeg', existingPaths: existing, deletions: ['Avatar/vegeta.jpeg'], renames: [{ oldPath: 'Avatar/vegeta.jpeg', newPath: 'Avatar/other.jpeg' }] });
  // 被标记删除但仍是另一个待重命名源：不能抢占，但删除已让它不再算占用，因此这里不会报同名；批量计划会因源路径冲突拦截。
  assert.equal(sourceBusy.newPath, 'Avatar/vegeta.jpeg');
  assert.throws(() => planGalleryMediaRename({ album: 'Avatar', oldName: 'old.jpeg', newName: 'taken.jpeg', existingPaths: existing, renames: [{ oldPath: 'Avatar/x.jpeg', newPath: 'Avatar/taken.jpeg' }] }), /已被另一个待重命名/);
});

test('移动分类草稿：默认保留原名，同名追加 _A/_B/_C 并跳过已占用后缀', () => {
  const existing = ['Animation/goku.jpeg', 'Avatar/goku.jpeg', 'Avatar/goku_A.jpeg', 'Avatar/other.png'];
  const draft = planGalleryMediaMove({ sourceAlbum: 'Animation', fileName: 'goku.jpeg', targetAlbum: 'Avatar', existingPaths: existing });
  assert.equal(draft.type, 'move');
  assert.equal(draft.oldPath, 'Animation/goku.jpeg');
  assert.equal(draft.newPath, 'Avatar/goku_B.jpeg');
  assert.equal(draft.newName, 'goku_B.jpeg');
  assert.equal(draft.conflictPolicy, 'suffix');
  const free = planGalleryMediaMove({ sourceAlbum: 'Animation', fileName: 'goku.jpeg', targetAlbum: 'Other', existingPaths: existing });
  assert.equal(free.newPath, 'Other/goku.jpeg');
  assert.throws(() => planGalleryMediaMove({ sourceAlbum: 'Avatar', fileName: 'goku.jpeg', targetAlbum: 'Avatar', existingPaths: existing }), /已经在目标相册/);
  assert.throws(() => planGalleryMediaMove({ sourceAlbum: 'Animation', fileName: 'goku.jpeg', targetAlbum: 'Avatar', existingPaths: existing, conflictPolicy: 'bad' }), /无效/);
});

test('移动同名策略：覆盖真实存在的旧文件（含大小写），放弃同名返回 null', () => {
  const existing = ['Animation/Goku.JPEG', 'Avatar/goku.jpeg'];
  const overwrite = planGalleryMediaMove({ sourceAlbum: 'Animation', fileName: 'Goku.JPEG', targetAlbum: 'Avatar', existingPaths: existing, conflictPolicy: 'overwrite' });
  assert.equal(overwrite.newPath, 'Avatar/goku.jpeg');
  assert.equal(overwrite.newName, 'goku.jpeg');
  assert.equal(overwrite.overwrite, true);
  assert.equal(planGalleryMediaMove({ sourceAlbum: 'Animation', fileName: 'Goku.JPEG', targetAlbum: 'Avatar', existingPaths: existing, conflictPolicy: 'skip' }), null);
  assert.throws(() => planGalleryMediaMove({ sourceAlbum: 'Animation', fileName: 'Goku.JPEG', targetAlbum: 'Avatar', existingPaths: existing, moves: [{ oldPath: 'Avatar/goku.jpeg', newPath: 'Other/goku.jpeg' }], conflictPolicy: 'overwrite' }), /也待重命名\/移动/);
  assert.throws(() => planGalleryMediaMove({ sourceAlbum: 'Animation', fileName: 'Goku.JPEG', targetAlbum: 'Avatar', existingPaths: existing, renames: [{ oldPath: 'Animation/x.jpeg', newPath: 'Avatar/goku.jpeg' }], conflictPolicy: 'overwrite' }), /同时被另一条草稿写入/);
});

test('批量计划：重命名复用已删除目标名、移动、删除、覆盖合并为一次发布输入', () => {
  const existing = ['Animation/a.png', 'Animation/b.png', 'Animation/old.png', 'Avatar/x.png', 'Other/gone.png'];
  const rename = planGalleryMediaRename({ album: 'Animation', oldName: 'old.png', newName: 'b.png', existingPaths: existing, deletions: ['Animation/b.png'] });
  const move = planGalleryMediaMove({ sourceAlbum: 'Animation', fileName: 'a.png', targetAlbum: 'Avatar', existingPaths: existing, renames: [rename] });
  const plan = buildGalleryMediaPlan({ existingPaths: existing, renames: [rename], moves: [move], deletions: ['Animation/b.png', 'Other/gone.png'] });
  assert.equal(plan.renameCount, 1);
  assert.equal(plan.moveCount, 1);
  assert.equal(plan.deleteCount, 1);
  assert.deepEqual(plan.renameOperations.map((op) => [op.oldPath, op.newPath]), [['Animation/old.png', 'Animation/b.png']]);
  assert.deepEqual(plan.moveOperations.map((op) => [op.oldPath, op.newPath]), [['Animation/a.png', 'Avatar/a.png']]);
  assert.deepEqual(plan.deletedPaths, ['Other/gone.png']);
  assert.deepEqual(plan.overwrittenDeletes, ['Animation/b.png']);
  assert.deepEqual(plan.deletions, ['Other/gone.png', 'Animation/old.png', 'Animation/a.png']);
  assert.equal(plan.deletions.includes('Animation/b.png'), false);
  assert.equal(plan.deletions.includes('Avatar/a.png'), false);
});

test('批量计划：覆盖移动把目标原文件视为被新 blob 替换，不算净删除', () => {
  const existing = ['Animation/old.png', 'Avatar/old.png'];
  const move = planGalleryMediaMove({ sourceAlbum: 'Animation', fileName: 'old.png', targetAlbum: 'Avatar', existingPaths: existing, conflictPolicy: 'overwrite' });
  const plan = buildGalleryMediaPlan({ existingPaths: existing, moves: [move], deletions: ['Avatar/old.png'] });
  assert.equal(plan.moveCount, 1);
  assert.equal(plan.deleteCount, 0);
  assert.deepEqual(plan.overwrittenDeletes, ['Avatar/old.png']);
  assert.deepEqual(plan.deletions, ['Animation/old.png']);
  assert.equal(plan.moveOperations[0].overwrite, true);
});

test('批量计划统一校验：源不存在、同时重命名并删除、目标被占用或草稿过期整体拒绝', () => {
  const existing = ['Animation/a.png', 'Avatar/b.png'];
  const rename = planGalleryMediaRename({ album: 'Animation', oldName: 'a.png', newName: 'c.png', existingPaths: existing });
  assert.throws(() => buildGalleryMediaPlan({ existingPaths: existing }), /没有待保存/);
  assert.throws(() => buildGalleryMediaPlan({ existingPaths: existing, renames: [{ ...rename, oldPath: 'Animation/missing.png' }] }), /已不存在/);
  assert.throws(() => buildGalleryMediaPlan({ existingPaths: existing, renames: [rename], deletions: ['Animation/a.png'] }), /不能同时标记/);
  assert.throws(() => buildGalleryMediaPlan({ existingPaths: existing, renames: [{ ...rename, newPath: 'Animation/changed.png' }] }), /目标已变化/);
  assert.throws(() => buildGalleryMediaPlan({ existingPaths: existing, deletions: ['Animation/missing.png'] }), /已不存在/);
  assert.throws(() => buildGalleryMediaPlan({ existingPaths: existing, renames: [{ ...rename, newName: 'b.png', newPath: 'Avatar/b.png', album: 'Avatar' }] }), /已不存在|已被|已存在/);
});

test('提交说明按重命名、移动、删除、上传汇总', () => {
  assert.equal(galleryMediaBatchMessage({ renameCount: 2, moveCount: 1, deleteCount: 3, uploadCount: 4 }), 'Draft box: rename 2 media, move 1 media, delete 3 media, upload 4 media via Gallery admin');
  assert.equal(galleryMediaBatchMessage({ renameCount: 0, moveCount: 0, deleteCount: 1 }), 'Draft box: delete 1 media via Gallery admin');
  assert.throws(() => galleryMediaBatchMessage({}), /没有需要提交/);
});
