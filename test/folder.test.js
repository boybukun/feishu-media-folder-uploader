import assert from 'node:assert/strict';
import test from 'node:test';
import { readDroppedFolder } from '../src/folder.js';
import { scanFolder } from '../src/import.js';

const item = entry => ({ kind: 'file', webkitGetAsEntry: () => entry });

function fileEntry(name, content = '实测，原始内容＋雪。') {
  return {
    name, isFile: true,
    file: resolve => resolve(new File([content], name, { type: name.endsWith('.mp4') ? 'video/mp4' : 'image/png' })),
  };
}

function directory(name, ...batches) {
  return {
    name, isDirectory: true,
    createReader() {
      let next = 0;
      return { readEntries: resolve => resolve(batches[next++] ?? []) };
    },
  };
}

test('拖放保留中文路径和内容，读取后续批次并沿用原行映射', async () => {
  const source = directory('素材（拖放）＋雪', [
    directory('02 视频组', [fileEntry('10 花絮.mp4'), fileEntry('2 开场.mp4')]),
  ], [fileEntry('01 封面（实测）＋雪.png')]);
  const folder = await readDroppedFolder([item(source)]);
  assert.equal(folder.name, '素材（拖放）＋雪');
  const cover = folder.files.find(file => file.name.startsWith('01 '));
  assert.equal(cover.webkitRelativePath, '素材（拖放）＋雪/01 封面（实测）＋雪.png');
  assert.equal(await cover.text(), '实测，原始内容＋雪。');
  assert.deepEqual(scanFolder(folder.files).groups.map(group => [
    group.label, group.files.map(file => file.name),
  ]), [
    ['01 封面（实测）＋雪.png', ['01 封面（实测）＋雪.png']],
    ['02 视频组', ['2 开场.mp4', '10 花絮.mp4']],
  ]);
});

test('拖放时保留空文件夹提示所需的名称，并拒绝单文件和多文件夹', async () => {
  const empty = await readDroppedFolder([item(directory('空文件夹'))]);
  assert.deepEqual(empty, { name: '空文件夹', files: [] });
  assert.equal(scanFolder(empty.files, 'name', empty.name).folderName, '空文件夹');
  await assert.rejects(readDroppedFolder([item(fileEntry('01.jpg'))]), /拖入一个文件夹/);
  await assert.rejects(readDroppedFolder([item(directory('甲')), item(directory('乙'))]), /一次只能拖入一个文件夹/);
});
