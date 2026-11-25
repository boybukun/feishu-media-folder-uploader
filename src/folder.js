async function readDirectory(directory, path, files) {
  const reader = directory.createReader();
  while (true) {
    const entries = await new Promise((resolve, reject) => reader.readEntries(resolve, reject));
    if (entries.length === 0) return;
    await Promise.all(entries.map(async entry => {
      const relativePath = path + '/' + entry.name;
      if (entry.isDirectory) {
        await readDirectory(entry, relativePath, files);
      } else if (entry.isFile) {
        const file = await new Promise((resolve, reject) => entry.file(resolve, reject));
        Object.defineProperty(file, 'webkitRelativePath', { value: relativePath });
        files.push(file);
      }
    }));
  }
}

export async function readDroppedFolder(items) {
  const entries = Array.from(items)
    .filter(item => item.kind === 'file')
    .map(item => item.webkitGetAsEntry?.());
  if (entries.length > 1) throw new Error('一次只能拖入一个文件夹。');
  if (!entries[0]) throw new Error('无法读取拖入的文件夹，请使用「浏览选择」。');
  const [directory] = entries;
  if (!directory.isDirectory) throw new Error('请从文件管理器拖入一个文件夹。');

  const files = [];
  try {
    await readDirectory(directory, directory.name, files);
  } catch (cause) {
    throw new Error('读取文件夹失败，请检查文件夹权限后重试。', { cause });
  }
  return { name: directory.name, files };
}
