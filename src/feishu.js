import { bitable, FieldType, ViewType } from '@lark-base-open/js-sdk';

async function visibleRows(view) {
  const ids = [];
  const seen = new Set();
  const pageTokens = new Set();
  let pageToken;
  do {
    const page = await view.getVisibleRecordIdListByPage({ pageSize: 200, pageToken });
    for (const id of page.recordIds) {
      if (typeof id !== 'string' || !id || seen.has(id)) {
        throw new Error('当前视图的行顺序读取异常，请刷新后重试。');
      }
      ids.push(id);
      seen.add(id);
    }
    if (!page.hasMore) return ids;
    pageToken = page.pageToken;
    if (pageToken == null || pageTokens.has(pageToken)) {
      throw new Error('无法读取完整的视图记录，请刷新后重试。');
    }
    pageTokens.add(pageToken);
  } while (true);
}

async function canAppend(view) {
  const [filter, sorts, groups] = await Promise.all([
    view.getFilterInfo(), view.getSortInfo(), view.getGroupInfo(),
  ]);
  return !filter?.conditions?.length && !sorts.length && !groups.length;
}

export const feishu = {
  async load() {
    const selection = await bitable.base.getSelection();
    const { tableId, viewId, fieldId } = selection;
    if (!tableId || !viewId) throw new Error('请打开一个多维表格的表格视图。');
    const table = await bitable.base.getTableById(tableId);
    const view = await table.getViewById(viewId);
    if (await view.getType() !== ViewType.Grid) {
      throw new Error('请切换到表格视图，再点击刷新表格。');
    }
    async function readRows({ checkAppend = true } = {}) {
      const [recordIds, appendAllowed] = await Promise.all([
        visibleRows(view), checkAppend ? canAppend(view) : undefined,
      ]);
      return { recordIds, appendAllowed };
    }
    const [fields, tableName, viewName, rowState, editable] = await Promise.all([
      table.getFieldMetaList(), table.getName(), view.getName(), readRows(), bitable.base.isEditable(),
    ]);
    const selectedField = fields.find(field => field.id === fieldId);
    return {
      tableId, viewId, tableName, viewName, editable, ...rowState, readRows,
      fields: fields.filter(field => field.type === FieldType.Attachment),
      selectedFieldId: selectedField?.type === FieldType.Attachment ? selectedField.id : null,
      invalidFieldName: selectedField && selectedField.type !== FieldType.Attachment ? selectedField.name : null,
      host: {
        async validateField(id) {
          const [editable, field] = await Promise.all([
            bitable.base.isEditable(), table.getFieldMetaById(id),
          ]);
          if (!editable) throw new Error('当前账号没有编辑权限。');
          if (field?.type !== FieldType.Attachment) throw new Error('目标列已不是附件字段，请重新选择。');
        },
        upload: files => bitable.base.batchUploadFile(files),
        async read(id, recordId) {
          return (await table.getCellValue(id, recordId)) ?? [];
        },
        update: (id, rows) => table.setRecords(rows.map(row => ({
          recordId: row.recordId,
          fields: { [id]: row.attachments },
        }))),
        async validateAppend(firstNewRow) {
          const [allowed, page] = await Promise.all([
            canAppend(view), view.getVisibleRecordIdListByPage({ pageSize: 1 }),
          ]);
          if (!allowed) throw new Error('视图已启用筛选、排序或分组，无法在末尾补行。');
          if (page.total !== firstNewRow - 1) {
            throw new Error('视图行数已变化，补行位置与预览不一致。请检查表格后开始新任务。');
          }
        },
        add: (id, rows) => table.addRecords(rows.map(row => ({ fields: { [id]: row.attachments } }))),
      },
    };
  },
  getSelection: () => bitable.base.getSelection(),
  onSelectionChange: callback => bitable.base.onSelectionChange(callback),
};
