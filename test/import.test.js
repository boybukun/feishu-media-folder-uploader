import assert from 'node:assert/strict';
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { scanFolder, planRows, runImport, createImport, describeImport } from '../src/import.js';

function media(path, lastModified = 1, content = '素材') {
  const name = path.split('/').at(-1);
  const file = new File([content], name, {
    type: name.endsWith('.mp4') ? 'video/mp4' : name.endsWith('.jpg') ? 'image/jpeg' : '',
    lastModified,
  });
  Object.defineProperty(file, 'webkitRelativePath', { value: path });
  return file;
}

test('中文文件名、路径和正文从实际文件到上传元数据逐字保留', async () => {
  const dir = await mkdtemp(join(tmpdir(), '飞书素材校验·'));
  try {
    const name = '封面（第 2 张）＋雪.jpg';
    const body = '原始素材，简体／繁體。';
    await writeFile(join(dir, name), body, { encoding: 'utf8' });
    const [actual] = await readdir(dir, { encoding: 'utf8' });
    assert.equal(actual, name);
    const content = await readFile(join(dir, actual), { encoding: 'utf8' });
    assert.equal(content, body);
    const file = media('杭州｜素材/' + actual, 1, content);
    const { groups, folderName } = scanFolder([file]);
    const mock = fakeHost();
    await runImport(createImport(planRows(groups, ['行一']), '附件'), mock);
    assert.equal(folderName, '杭州｜素材');
    assert.equal(mock.cells.get('行一')[1].name, name);
    assert.equal(await mock.uploaded[0].text(), body);
  } finally {
    await rm(dir, { recursive: true });
  }
});

test('单文件各占一行，数字文件名按自然顺序排列', () => {
  const files = [10, 2, 1, 9, 3, 8, 4, 7, 5, 6].map(i => media('素材/' + i + '.jpg'));
  const { groups } = scanFolder(files);
  const rows = planRows(groups, Array.from({ length: 10 }, (_, i) => '行' + (i + 1)));
  assert.deepEqual(rows.map(row => [row.recordId, row.files[0].name]),
    Array.from({ length: 10 }, (_, i) => ['行' + (i + 1), (i + 1) + '.jpg']));
});

test('混合目录按直属项目分组，保留子目录内顺序并报告跳过文件', () => {
  const files = [
    media('素材/03 视频/10.mp4'), media('素材/03 视频/2.mp4'),
    media('素材/01.jpg'), media('素材/02 图片/2.jpg'),
    media('素材/02 图片/1.jpg'), media('素材/02 图片/细节/3.jpg'),
    media('素材/说明.txt'),
  ];
  const { groups, skipped } = scanFolder(files);
  assert.deepEqual(groups.map(group => [group.label, group.files.map(file => file.name)]), [
    ['01.jpg', ['01.jpg']],
    ['02 图片', ['1.jpg', '2.jpg', '3.jpg']],
    ['03 视频', ['2.mp4', '10.mp4']],
  ]);
  assert.equal(skipped, 1);
});

test('日期排序可升降，文件夹以组内最近修改的文件为准', () => {
  const files = [media('素材/A/1.jpg', 1), media('素材/A/2.jpg', 5), media('素材/B.mp4', 3)];
  assert.deepEqual(scanFolder(files, 'oldest').groups.map(group => group.label), ['B.mp4', 'A']);
  const { groups } = scanFolder(files, 'newest');
  assert.deepEqual(groups.map(group => group.label), ['A', 'B.mp4']);
  assert.deepEqual(groups[0].files.map(file => file.name), ['2.jpg', '1.jpg']);
});

test('固定选中起始行，行数不足时保留待新增位置，过期选中行报错', () => {
  const { groups } = scanFolder([media('素材/1.jpg'), media('素材/2.jpg'), media('素材/3.jpg')]);
  const rows = planRows(groups, ['甲', '乙', '丙'], '乙');
  assert.deepEqual(rows.map(row => [row.rowNumber, row.recordId]), [[2, '乙'], [3, '丙'], [4, null]]);
  assert.throws(() => planRows(groups, ['甲'], '乙'), /起始行/);
});

function fakeHost() {
  const cells = new Map([['行一', [{ token: '原件', name: '已有附件.jpg' }]]]);
  const uploaded = [];
  return {
    cells, uploaded,
    validateField: async () => {},
    async upload(files) {
      return files.map(file => '素材-' + uploaded.push(file));
    },
    async read(fieldId, recordId) { return cells.get(recordId) ?? []; },
    async update(fieldId, rows) {
      for (const row of rows) cells.set(row.recordId, row.attachments);
      return rows.map(row => row.recordId);
    },
    async add(fieldId, rows) {
      return rows.map((row, i) => {
        const id = '新增-' + i;
        cells.set(id, row.attachments);
        return id;
      });
    },
  };
}

test('按返回顺序写入附件，保留原件，自动补行，进度达到完成', async () => {
  const { groups } = scanFolder([media('素材/甲/1.jpg'), media('素材/甲/2.mp4'), media('素材/乙/3.jpg')]);
  const job = createImport(planRows(groups, ['行一']), '附件');
  const mock = fakeHost();
  const progress = [];
  await runImport(job, mock, value => progress.push(value));
  assert.deepEqual(mock.cells.get('行一').map(item => item.name), ['已有附件.jpg', '1.jpg', '2.mp4']);
  assert.deepEqual(mock.cells.get('新增-0').map(item => item.name), ['3.jpg']);
  assert.equal(progress[0].stage, 'upload');
  assert.deepEqual(progress.at(-1), {
    stage: 'done', uploaded: 3, totalFiles: 3, uploadedBytes: 18, totalBytes: 18,
    batchFiles: 0, written: 2, totalRows: 2, remainingUploadBatches: 0, remainingWriteBatches: 0,
  });
});

test('替换模式会在素材上传成功后仅写入目标行的新附件', async () => {
  const { groups } = scanFolder([media('替换/甲组/2.mp4'), media('替换/甲组/1.jpg')]);
  const mock = fakeHost();
  mock.cells.set('行二', [{ token: '旁边', name: '另一行.jpg' }]);
  const upload = mock.upload;
  mock.upload = async files => {
    assert.equal(mock.cells.get('行一')[0].name, '已有附件.jpg');
    return upload(files);
  };
  await runImport(createImport(planRows(groups, ['行一', '行二']), '附件', 'replace'), mock);
  assert.deepEqual(mock.cells.get('行一').map(item => item.name), ['1.jpg', '2.mp4']);
  assert.deepEqual(mock.cells.get('行二').map(item => item.name), ['另一行.jpg']);
});

test('替换模式上传失败时不会清空原有附件', async () => {
  const files = Array.from({ length: 21 }, (_, i) => media('替换/甲组/' + (i + 1) + '.jpg'));
  const { groups } = scanFolder(files);
  const mock = fakeHost();
  const upload = mock.upload;
  mock.upload = async batch => batch.length === 20 ? upload(batch) : [];
  await assert.rejects(runImport(createImport(planRows(groups, ['行一']), '附件', 'replace'), mock), /凭证/);
  assert.equal(mock.uploaded.length, 20);
  assert.deepEqual(mock.cells.get('行一').map(item => item.name), ['已有附件.jpg']);
});

test('替换模式重试时跳过飞书已确认写入的行', async () => {
  const { groups } = scanFolder([media('替换/1.jpg'), media('替换/2.jpg')]);
  const mock = fakeHost();
  const job = createImport(planRows(groups, ['行一', '行二']), '附件', 'replace');
  const update = mock.update;
  mock.update = (fieldId, changed) => update(fieldId, changed.filter(row => row.recordId === '行一'));
  await assert.rejects(runImport(job, mock), /部分记录/);
  mock.update = (fieldId, changed) => {
    assert.deepEqual(changed.map(row => row.recordId), ['行二']);
    return update(fieldId, changed);
  };
  await runImport(job, mock);
  assert.equal(mock.uploaded.length, 2);
  assert.deepEqual(mock.cells.get('行一').map(item => item.name), ['1.jpg']);
  assert.deepEqual(mock.cells.get('行二').map(item => item.name), ['2.jpg']);
});

test('字段校验失败时不上传；响应丢失后用相同 token 重试不重复追加', async () => {
  const { groups } = scanFolder([media('素材/1.jpg')]);
  const job = createImport(planRows(groups, ['行一']), '附件');
  const mock = fakeHost();
  mock.validateField = async () => { throw new Error('请选择附件字段'); };
  await assert.rejects(runImport(job, mock), /附件字段/);
  assert.equal(mock.uploaded.length, 0);
  mock.validateField = async () => {};
  const update = mock.update;
  mock.update = async (...args) => {
    await update(...args);
    throw new Error('网络中断');
  };
  await assert.rejects(runImport(job, mock), /网络中断/);
  mock.update = update;
  await runImport(job, mock);
  assert.equal(mock.uploaded.length, 1);
  assert.equal(mock.cells.get('行一').length, 2);
});

test('批次顺序执行并验证返回文件凭证，异常批次不会写表', async () => {
  const files = Array.from({ length: 21 }, (_, i) => media('素材/' + (i + 1) + '.jpg'));
  const { groups } = scanFolder(files);
  const job = createImport(planRows(groups, ['行一']), '附件');
  const mock = fakeHost();
  const upload = mock.upload;
  let active = 0;
  mock.upload = async batch => {
    assert.equal(active++, 0);
    await new Promise(resolve => setTimeout(resolve, 1));
    active--;
    return batch[0].name === '1.jpg' ? upload(batch) : [];
  };
  await assert.rejects(runImport(job, mock), /凭证/);
  assert.equal(mock.uploaded.length, 20);
  assert.equal(mock.cells.get('行一').length, 1);
});

test('两段实测大小的视频合并上传，超过容量的后续文件另起一批', async () => {
  const files = [46_473_609, 52_273_342, 4 * 1024 ** 2].map((size, index) => {
    const group = index < 2 ? '01 视频组' : '02 视频组';
    const file = media(`素材/${group}/${index + 1} 横版实测.mp4`);
    Object.defineProperty(file, 'size', { value: size });
    return file;
  });
  const { groups } = scanFolder(files);
  const mock = fakeHost();
  const upload = mock.upload;
  const batches = [];
  mock.upload = batch => {
    batches.push(batch.map(file => file.name));
    return upload(batch);
  };
  const rows = planRows(groups, ['行一']);
  assert.deepEqual(describeImport(rows), {
    uploadBytes: 46_473_609 + 52_273_342 + 4 * 1024 ** 2, uploadBatches: 2, writeBatches: 2,
  });
  const progress = [];
  await runImport(createImport(rows, '附件', 'replace'), mock, value => progress.push(value));
  assert.deepEqual(batches, [['1 横版实测.mp4', '2 横版实测.mp4'], ['3 横版实测.mp4']]);
  assert.deepEqual(mock.cells.get('行一').map(file => file.name), batches[0]);
  assert.deepEqual(mock.cells.get('新增-0').map(file => file.name), batches[1]);
  assert.deepEqual(progress.map(({ remainingUploadBatches, remainingWriteBatches }) =>
    [remainingUploadBatches, remainingWriteBatches]), [[2, 2], [1, 2], [0, 2], [0, 1], [0, 0], [0, 0]]);
});

test('进度只累计飞书确认的文件字节，失败重试保留上一批字节数', async () => {
  const files = Array.from({ length: 21 }, (_, i) =>
    media('素材/' + (i + 1) + '.jpg', 1, i === 20 ? '视频内容更大' : '图'));
  const { groups } = scanFolder(files);
  const job = createImport(planRows(groups, ['行一']), '附件');
  const mock = fakeHost();
  const upload = mock.upload;
  mock.upload = async batch => batch.length === 20 ? upload(batch) : [];
  const progress = [];
  await assert.rejects(runImport(job, mock, value => progress.push(value)), /凭证/);
  assert.deepEqual(progress.map(info => [info.uploadedBytes, info.totalBytes, info.batchFiles]), [
    [0, 78, 20], [60, 78, 1],
  ]);
  mock.upload = upload;
  await runImport(job, mock, value => progress.push(value));
  assert.equal(progress[2].uploadedBytes, 60);
  assert.equal(progress.at(-1).uploadedBytes, 78);
});

test('新增记录结果不明时停止重复新增', async () => {
  const { groups } = scanFolder([media('素材/1.jpg')]);
  const job = createImport(planRows(groups, []), '附件');
  const mock = fakeHost();
  mock.add = async () => [];
  await assert.rejects(runImport(job, mock), /新增记录结果/);
  mock.add = async () => { throw new Error('不应再次新增'); };
  await assert.rejects(runImport(job, mock), /新增记录结果/);
});

test('上传期间视图限制发生变化时暂停写表，修复后沿用已上传文件', async () => {
  const { groups } = scanFolder([media('素材/1.jpg'), media('素材/2.jpg')]);
  const job = createImport(planRows(groups, ['行一']), '附件');
  const mock = fakeHost();
  mock.validateAppend = async () => { throw new Error('视图已启用筛选'); };
  await assert.rejects(runImport(job, mock), /视图已启用筛选/);
  assert.equal(mock.cells.get('行一').length, 1);
  assert.equal(job.uncertainAdd, false);
  mock.validateAppend = async () => {};
  await runImport(job, mock);
  assert.equal(mock.uploaded.length, 2);
  assert.equal(mock.cells.get('行一').length, 2);
});
