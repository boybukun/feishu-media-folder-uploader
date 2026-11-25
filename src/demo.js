const records = ['demo1', 'demo2', 'demo3'];
const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
const readRows = async () => ({ recordIds: [...records], appendAllowed: true });

export const demo = {
  async load() {
    return {
      tableId: 'demo', viewId: 'demo', tableName: '素材库', viewName: '全部素材',
      ...await readRows(), readRows, editable: true,
      fields: [{ id: 'assets', name: '素材附件' }], selectedFieldId: 'assets',
      host: {
        async validateField(id) {
          if (id !== 'assets') throw new Error('请选择附件字段。');
        },
        async upload(files) {
          await wait(800);
          return files.map(() => crypto.randomUUID());
        },
        async read() { return []; },
        async update(id, rows) {
          await wait(400);
          return rows.map(row => row.recordId);
        },
        async add(id, rows) {
          await wait(400);
          const ids = rows.map(() => crypto.randomUUID());
          records.push(...ids);
          return ids;
        },
      },
    };
  },
  async getSelection() { return { tableId: 'demo', viewId: 'demo', recordId: 'demo2' }; },
  onSelectionChange() {},
};

export function sampleFiles() {
  const paths = [
    '01 封面（杭州）.jpg', '02 城市照片/1 街道.jpg', '02 城市照片/2 夜景.jpg',
    '02 城市照片/10 江边.jpg', '03 视频片段/1 开场.mp4', '03 视频片段/2 花絮.mp4',
    '04 片尾.mp4', '拍摄说明.txt',
  ];
  return paths.map((path, i) => {
    const file = new File(['演示素材'], path.split('/').at(-1), { lastModified: i + 1 });
    Object.defineProperty(file, 'webkitRelativePath', { value: '杭州拍摄素材/' + path });
    return file;
  });
}
