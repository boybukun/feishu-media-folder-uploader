import './style.css';
import { readDroppedFolder } from './folder.js';
import { createRemainingEstimate, estimateBeforeUpload, formatDuration, formatEstimate } from './estimate.js';
import { createImport, describeImport, planRows, runImport, scanFolder } from './import.js';

const node = id => document.getElementById(id);
const embedded = window.parent !== window;
const demoMode = !embedded && new URLSearchParams(location.search).get('demo') === '1';
const previewStep = 40;
let source;
let context;
let localFolder = { files: [] };
let scan = scanFolder([]);
let rows = [];
let previewWork;
let startId = null;
let previewLimit = previewStep;
let job;
let uploadHost;
let loading = false;
let selecting = false;
let readingFolder = false;
let busy = false;
let complete = false;
let activeSeconds = 0;
let outcome = '';
let rowError = '';
let folderError = '';

const isLocked = () => loading || selecting || readingFolder || busy || Boolean(job);
const canChooseFolder = () => Boolean(context) && !loading && !selecting && !readingFolder &&
  !busy && (!job || complete);
const sizeFormat = new Intl.NumberFormat('zh-CN', { maximumFractionDigits: 1 });

function show(id, value) {
  const element = node(id);
  element.textContent = value;
  element.hidden = !value;
}

function errorMessage(error) {
  if (error instanceof Error) return error.message;
  if (typeof error?.message === 'string') return error.message;
  return '操作失败，请检查飞书权限和网络连接后重试。';
}

function configureField(previous) {
  const choices = context.fields.map(field => new Option(field.name, field.id));
  node('field').replaceChildren(new Option('请选择附件字段', ''), ...choices);
  const validPrevious = context.fields.some(field => field.id === previous);
  node('field').value = validPrevious ? previous : context.selectedFieldId ??
    (context.fields.length === 1 && !context.invalidFieldName ? context.fields[0].id : '');
}

async function refresh() {
  if (!source || loading || selecting || busy || job) return;
  loading = true;
  show('notice', '');
  render();
  try {
    const next = await source.load();
    const sameTable = context?.tableId === next.tableId;
    const sameView = sameTable && context?.viewId === next.viewId;
    const previousField = sameTable ? node('field').value : '';
    if (!sameView || !next.recordIds.includes(startId)) startId = null;
    if (!sameView) node('write-mode').value = 'append';
    context = next;
    rowError = '';
    configureField(previousField);
  } catch (error) {
    context = undefined;
    show('notice', errorMessage(error));
  } finally {
    loading = false;
    updatePlan();
  }
}

function makePreviewRow(row) {
  const detail = document.createElement('details');
  detail.className = 'preview-row';
  const head = document.createElement('summary');
  const position = document.createElement('span');
  position.className = 'target-number';
  position.textContent = '第 ' + row.rowNumber + ' 行';
  if (!row.recordId) {
    const status = document.createElement('span');
    status.className = 'new-row';
    status.textContent = '新增';
    position.append(status);
  }
  const label = document.createElement('span');
  label.className = 'group-name';
  label.textContent = row.label;
  label.title = row.label;
  const count = document.createElement('span');
  count.className = 'group-count';
  count.textContent = String(row.files.length);
  count.setAttribute('aria-label', row.files.length + ' 个文件');
  head.append(position, label, count);
  const fileList = document.createElement('ul');
  fileList.className = 'file-list';
  detail.addEventListener('toggle', () => {
    if (!detail.open || fileList.childElementCount) return;
    for (const file of row.files) {
      const item = document.createElement('li');
      item.textContent = file.name;
      item.title = file.webkitRelativePath;
      fileList.append(item);
    }
  });
  detail.append(head, fileList);
  return detail;
}

function formatBytes(bytes) {
  const [size, unit] = bytes >= 1e9 ? [bytes / 1e9, 'GB'] : bytes >= 1e6 ? [bytes / 1e6, 'MB'] :
    bytes >= 1e3 ? [bytes / 1e3, 'KB'] : [bytes, 'B'];
  return sizeFormat.format(size) + ' ' + unit;
}

function setProgress(label, percent, details, time = '') {
  node('progress-block').hidden = false;
  node('progress-label').textContent = label;
  node('percent').textContent = percent + '%';
  node('progress').value = percent;
  node('counts').textContent = details;
  show('progress-time', time);
}

function renderProgress(progress, estimate) {
  const { stage, uploaded, totalFiles, uploadedBytes, totalBytes, batchFiles, written, totalRows } = progress;
  const percent = Math.floor(90 * uploadedBytes / totalBytes + 10 * written / totalRows);
  const remaining = percent < 100 ? '预计剩余约 ' + formatEstimate(estimate(progress, performance.now() / 1000)) : '';
  if (stage === 'upload') {
    const size = formatBytes(uploadedBytes) + ' / ' + formatBytes(totalBytes);
    setProgress('上传素材中', percent, '已上传 ' + uploaded + ' / ' + totalFiles + ' 个文件 · ' + size +
      ' · 本批 ' + batchFiles + ' 个', remaining);
  } else {
    setProgress(stage === 'done' ? '上传完成' : '写入表格中', percent,
      '已写入 ' + written + ' / ' + totalRows + ' 行 · ' + uploaded + ' 个文件已上传', remaining);
  }
}

function render() {
  node('context').textContent = loading ? '正在读取当前表格…' : context ?
    (demoMode ? '本地演示 · ' : '') + context.tableName + ' / ' + context.viewName :
    '飞书多维表格';
  node('refresh').hidden = !source;
  const locked = isLocked();
  node('refresh').disabled = locked;
  node('controls').hidden = !context;
  node('actions').hidden = !context;
  if (!context) return;

  const rowNumber = startId === null ? 1 : context.recordIds.indexOf(startId) + 1;
  const selected = Boolean(node('field').value);
  const newRows = rows.filter(row => !row.recordId).length;
  const files = scan.groups.reduce((total, group) => total + group.files.length, 0);
  for (const id of ['sort', 'use-selection', 'use-first', 'write-mode']) node(id).disabled = locked;
  node('pick').disabled = !canChooseFolder();
  node('pick').textContent = scan.folderName ? '更换文件夹' : '浏览文件夹';
  node('field').disabled = locked || !context.fields.length;
  node('start-label').textContent = '第 ' + rowNumber + ' 行';
  const replacing = node('write-mode').value === 'replace';
  node('write-mode-hint').hidden = !replacing;
  node('use-selection').textContent = selecting ? '正在识别…' : '使用选中行';
  node('use-first').hidden = startId === null;
  show('field-warning', !context.fields.length ? '请先在表格中新增附件字段，或将可修改的字段改为附件类型，然后刷新表格。' :
    !selected && context.invalidFieldName ? '「' + context.invalidFieldName + '」的类型不是附件，请重新选择。' :
    !context.editable ? '当前账号没有编辑权限。' : '');
  node('drop-zone').setAttribute('aria-disabled', String(!canChooseFolder()));
  node('drop-zone').classList.toggle('has-folder', Boolean(scan.folderName));
  node('folder-name').textContent = scan.folderName || '选择素材文件夹';
  node('folder-name').title = scan.folderName;
  node('folder-meta').textContent = readingFolder ? '正在读取文件清单…' :
    complete ? '可直接拖入下一批文件夹' :
    scan.folderName ? files + ' 个图片或视频' : '可拖入文件夹 · 支持图片和视频';
  show('folder-warning', folderError);
  node('summary').textContent = files ? rows.length + ' 行 · ' + files + ' 个文件' : '';
  node('preview-empty').hidden = Boolean(rows.length) || !scan.folderName;
  node('preview-list').replaceChildren(...rows.slice(0, previewLimit).map(makePreviewRow));
  node('preview-table').hidden = !rows.length;
  node('more').hidden = rows.length <= previewLimit;
  const previewNotes = [];
  if (newRows && context.appendAllowed) previewNotes.push('本次将新增 ' + newRows + ' 行。');
  if (scan.skipped) previewNotes.push('已跳过 ' + scan.skipped + ' 个非图片或视频文件。');
  show('preview-note', previewNotes.join(' '));
  const previewError = rowError ||
    (scan.issues.length ? '有 ' + scan.issues.length + ' 个文件不符合上传要求，请检查大小和文件名。首个文件为「' + scan.issues[0] + '」。' : '') ||
    (newRows && !context.appendAllowed ? '当前视图启用了筛选、排序或分组。请先补足可见记录，或切到常规表格视图。' : '');
  show('preview-error', previewError);
  node('preview').hidden = !scan.folderName && !previewError;
  const showEstimate = previewWork && !readingFolder && !busy && !job && !previewError;
  node('preview-meta').hidden = !showEstimate;
  node('preview-size').textContent = showEstimate ? formatBytes(previewWork.uploadBytes) : '';
  node('preview-time').textContent = showEstimate ? '约 ' + formatEstimate(estimateBeforeUpload(previewWork)) : '';
  show('outcome', outcome);
  node('outcome').classList.toggle('success', complete);
  node('reset').hidden = !job || busy || readingFolder;
  node('start').hidden = complete || Boolean(job?.uncertainAdd);
  node('start').disabled = loading || selecting || readingFolder || busy || !selected || !rows.length ||
    Boolean(previewError) || !context.editable;
  node('start').textContent = busy ? '处理中…' : job ? '重试本次任务' : '开始上传';
}

function updatePlan() {
  scan = scanFolder(localFolder.files, node('sort').value, localFolder.name);
  rows = context ? planRows(scan.groups, context.recordIds, startId) : [];
  previewWork = rows.length && !scan.issues.length ? describeImport(rows) : undefined;
  previewLimit = previewStep;
  render();
}

async function useSelectedRow() {
  if (node('use-selection').disabled) return;
  selecting = true;
  render();
  try {
    const selection = await source.getSelection();
    if (selection.tableId !== context.tableId || selection.viewId !== context.viewId) {
      rowError = '表格视图已切换，请刷新侧栏后重新选择起始行。';
      return;
    }
    if (!selection.recordId) {
      rowError = '请先在当前表格视图中点选一个单元格。';
      return;
    }
    const rowState = await context.readRows();
    context = { ...context, ...rowState };
    if (!context.recordIds.includes(startId)) startId = null;
    if (!context.recordIds.includes(selection.recordId)) {
      rowError = '选中的记录当前不可见，请点选视图中另一条可见记录。';
      return;
    }
    startId = selection.recordId;
    rowError = '';
  } catch (error) {
    rowError = errorMessage(error);
  } finally {
    selecting = false;
    updatePlan();
  }
}

function confirmReplacement(existingRows) {
  const first = existingRows[0].rowNumber;
  const last = existingRows.at(-1).rowNumber;
  const range = first === last ? '第 ' + first + ' 行' : '第 ' + first + '–' + last + ' 行';
  const fieldName = node('field').selectedOptions[0].text;
  node('replace-target').textContent = '将替换「' + fieldName + '」中' + range + '的附件。';
  const dialog = node('replace-dialog');
  dialog.returnValue = '';
  dialog.showModal();
  return new Promise(resolve => {
    dialog.addEventListener('close', () => resolve(dialog.returnValue === 'replace'), { once: true });
  });
}

async function upload() {
  if (node('start').disabled || node('start').hidden) return;
  busy = true;
  outcome = '';
  render();
  let cancelled = false;
  let started;
  try {
    const fieldValidated = !job;
    if (!job) {
      const writeMode = node('write-mode').value;
      const existingRows = rows.filter(row => row.recordId);
      if (writeMode === 'replace' && existingRows.length && !(await confirmReplacement(existingRows))) {
        cancelled = true;
        return;
      }
      started = performance.now();
      setProgress('核对表格中', 0, '正在确认附件字段和目标行',
        '预计剩余约 ' + formatEstimate(estimateBeforeUpload(previewWork)));
      const fieldId = node('field').value;
      const checkAppend = existingRows.length !== rows.length;
      const [selection, rowState] = await Promise.all([
        source.getSelection(), context.readRows({ checkAppend }), context.host.validateField(fieldId),
      ]);
      if (selection.tableId !== context.tableId || selection.viewId !== context.viewId) {
        throw new Error('当前表格视图已切换，请刷新表格并确认新的行映射。');
      }
      const freshRows = planRows(scan.groups, rowState.recordIds, startId);
      if (freshRows.some((row, index) => row.recordId !== rows[index].recordId || row.rowNumber !== rows[index].rowNumber)) {
        throw new Error('表格行已变化，请刷新表格并重新确认行映射。');
      }
      if (checkAppend && !rowState.appendAllowed) {
        throw new Error('视图已启用筛选、排序或分组，请刷新表格后重新确认。');
      }
      job = createImport(freshRows, fieldId, writeMode);
      uploadHost = context.host;
    }
    started ??= performance.now();
    const estimate = createRemainingEstimate();
    await runImport(job, uploadHost, progress => renderProgress(progress, estimate), { fieldValidated });
    complete = true;
    outcome = '已将 ' + job.files.length + ' 个文件写入 ' + job.rows.length + ' 行。';
  } catch (error) {
    outcome = errorMessage(error);
    if (!node('progress-block').hidden) node('progress-label').textContent = '任务中断';
    show('progress-time', '');
  } finally {
    if (started !== undefined) activeSeconds += (performance.now() - started) / 1000;
    if (complete) show('progress-time', '本次用时 ' + formatDuration(activeSeconds));
    busy = false;
    render();
    if (cancelled) node('start').focus();
  }
}

function clearJob() {
  job = undefined;
  uploadHost = undefined;
  complete = false;
  activeSeconds = 0;
  outcome = '';
  node('progress-block').hidden = true;
}

function setFolder(folder) {
  const startingNext = complete;
  clearJob();
  localFolder = folder;
  folderError = '';
  if (startingNext) {
    node('write-mode').value = 'append';
    void refresh();
  } else {
    updatePlan();
  }
}

async function reset() {
  if (!complete) startId = null;
  clearJob();
  localFolder = { files: [] };
  folderError = '';
  node('folder').value = '';
  node('write-mode').value = 'append';
  await refresh();
}

const dropZone = node('drop-zone');
const carriesFiles = event => event.dataTransfer?.types.includes('Files');

for (const type of ['dragover', 'drop']) {
  window.addEventListener(type, event => {
    if (carriesFiles(event)) event.preventDefault();
  });
}
dropZone.addEventListener('dragover', event => {
  if (!carriesFiles(event)) return;
  const available = canChooseFolder();
  event.preventDefault();
  event.dataTransfer.dropEffect = available ? 'copy' : 'none';
  dropZone.classList.toggle('dragging', available);
});
dropZone.addEventListener('dragleave', event => {
  if (!dropZone.contains(event.relatedTarget)) dropZone.classList.remove('dragging');
});
dropZone.addEventListener('drop', async event => {
  dropZone.classList.remove('dragging');
  if (!carriesFiles(event)) return;
  event.preventDefault();
  if (!canChooseFolder()) return;
  readingFolder = true;
  folderError = '';
  let folder;
  try {
    const selection = readDroppedFolder(event.dataTransfer.items);
    render();
    folder = await selection;
  } catch (error) {
    folderError = errorMessage(error);
  }
  readingFolder = false;
  if (folder) setFolder(folder);
  else render();
});

node('pick').addEventListener('click', () => node('folder').click());
node('folder').addEventListener('change', event => {
  const files = Array.from(event.target.files);
  event.target.value = '';
  if (files.length && canChooseFolder()) setFolder({ files });
});
node('sort').addEventListener('change', updatePlan);
node('field').addEventListener('change', () => { outcome = ''; render(); });
node('write-mode').addEventListener('change', () => { outcome = ''; render(); });
node('use-selection').addEventListener('click', useSelectedRow);
node('use-first').addEventListener('click', () => { startId = null; rowError = ''; updatePlan(); });
node('refresh').addEventListener('click', async () => { outcome = ''; await refresh(); });
node('more').addEventListener('click', () => { previewLimit += previewStep; render(); });
node('start').addEventListener('click', upload);
node('reset').addEventListener('click', reset);

async function connect() {
  if (demoMode) {
    const { demo, sampleFiles } = await import('./demo.js');
    source = demo;
    localFolder = { files: sampleFiles() };
  } else if (embedded) {
    ({ feishu: source } = await import('./feishu.js'));
  } else {
    show('notice', '请通过飞书多维表格的「插件 → 自定义插件」打开此工具。');
    render();
    return;
  }

  await refresh();
  source.onSelectionChange(({ data }) => {
    if (data && (context?.tableId !== data.tableId || context?.viewId !== data.viewId)) void refresh();
  });
}

connect().catch(error => {
  show('notice', errorMessage(error));
  render();
});
