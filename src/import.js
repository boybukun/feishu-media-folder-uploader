const MAX_FILE_SIZE = 2 * 1024 ** 3;
const UPLOAD_COUNT = 20;
const UPLOAD_BYTES = 96 * 1024 ** 2;
const UPDATE_COUNT = 100;
const READ_CONCURRENCY = 12;

const mediaTypes = new Map(Object.entries({
  jpg: 'image/jpeg', jpeg: 'image/jpeg', jfif: 'image/jpeg', png: 'image/png',
  gif: 'image/gif', webp: 'image/webp', avif: 'image/avif', bmp: 'image/bmp',
  svg: 'image/svg+xml', tiff: 'image/tiff', tif: 'image/tiff', heic: 'image/heic',
  heif: 'image/heif', ico: 'image/x-icon',
  mp4: 'video/mp4', mov: 'video/quicktime', m4v: 'video/x-m4v', webm: 'video/webm',
  mkv: 'video/x-matroska', avi: 'video/x-msvideo', wmv: 'video/x-ms-wmv',
  mpeg: 'video/mpeg', mpg: 'video/mpeg', '3gp': 'video/3gpp', flv: 'video/x-flv',
  ts: 'video/mp2t', mts: 'video/mp2t', m2ts: 'video/mp2t',
}));
const natural = new Intl.Collator('zh-CN', { numeric: true, sensitivity: 'base' });

function mediaType(file) {
  if (/^(image|video)\//.test(file.type)) return file.type;
  const dot = file.name.lastIndexOf('.');
  return dot < 0 ? undefined : mediaTypes.get(file.name.slice(dot + 1).toLowerCase());
}

function compareName(a, b) {
  return natural.compare(a, b) || Number(a > b) - Number(a < b);
}

function compareDate(a, b, sort) {
  if (sort === 'oldest') return a - b;
  if (sort === 'newest') return b - a;
  return 0;
}

export function scanFolder(files, sort = 'name', folderName = '') {
  const groupsByPath = new Map();
  let skipped = 0;
  const issues = [];
  for (const file of files) {
    const parts = file.webkitRelativePath.split('/');
    const [root, label] = parts;
    folderName ||= root;
    if (!mediaType(file)) {
      skipped++;
      continue;
    }
    if (file.size === 0 || file.size > MAX_FILE_SIZE || file.name.length > 250 || /[\\/?]/.test(file.name)) {
      issues.push(file.webkitRelativePath);
    }
    let group = groupsByPath.get(label);
    if (!group) {
      group = { label, kind: parts.length > 2 ? 'folder' : 'file', files: [], lastModified: file.lastModified };
      groupsByPath.set(label, group);
    }
    group.lastModified = Math.max(group.lastModified, file.lastModified);
    group.files.push(file);
  }

  const compare = sort === 'name-desc' ? (a, b) => compareName(b, a) : compareName;
  const groups = [...groupsByPath.values()];
  groups.sort((a, b) => compareDate(a.lastModified, b.lastModified, sort) || compare(a.label, b.label));
  for (const { files } of groups) {
    files.sort((a, b) =>
      compareDate(a.lastModified, b.lastModified, sort) ||
      compare(a.name, b.name) ||
      compare(a.webkitRelativePath, b.webkitRelativePath));
  }
  return { folderName, groups, skipped, issues };
}

export function planRows(groups, recordIds, startId = null) {
  const startIndex = startId === null ? 0 : recordIds.indexOf(startId);
  if (startIndex < 0) throw new Error('起始行已不在当前视图，请重新选择。');
  return groups.map((group, index) => ({
    ...group,
    rowNumber: startIndex + index + 1,
    recordId: recordIds[startIndex + index] ?? null,
  }));
}

function prepareUploads(rows) {
  const files = rows.flatMap((row, rowIndex) => row.files.map(file => ({ file, rowIndex })));
  const batchEnds = [];
  let totalBytes = 0;
  let batchBytes = 0;
  let start = 0;
  for (const [index, { file }] of files.entries()) {
    if (index - start === UPLOAD_COUNT || (index > start && batchBytes + file.size > UPLOAD_BYTES)) {
      batchEnds.push(index);
      batchBytes = 0;
      start = index;
    }
    batchBytes += file.size;
    totalBytes += file.size;
  }
  if (files.length) batchEnds.push(files.length);
  return { files, batchEnds, totalBytes };
}

function countWriteBatches(existing, added) {
  return Math.ceil(existing / UPDATE_COUNT) + Math.ceil(added / UPDATE_COUNT);
}

export function describeImport(rows) {
  const { batchEnds, totalBytes } = prepareUploads(rows);
  const existing = rows.filter(row => row.recordId).length;
  return { uploadBytes: totalBytes, uploadBatches: batchEnds.length, writeBatches: countWriteBatches(existing, rows.length - existing) };
}

export function createImport(rows, fieldId, writeMode = 'append') {
  if (writeMode !== 'append' && writeMode !== 'replace') throw new Error('请选择有效的写入方式。');
  return {
    fieldId,
    writeMode,
    rows: rows.map(row => ({ ...row, attachments: [], written: false })),
    ...prepareUploads(rows),
    uploaded: 0,
    uploadedBytes: 0,
    uploadedBatches: 0,
    uncertainAdd: false,
  };
}

function validIds(ids, count) {
  return Array.isArray(ids) && ids.length === count &&
    ids.every(id => typeof id === 'string' && id !== '') && new Set(ids).size === count;
}

async function appendUpdates(host, fieldId, rows) {
  const changed = [];
  for (let i = 0; i < rows.length; i += READ_CONCURRENCY) {
    await Promise.all(rows.slice(i, i + READ_CONCURRENCY).map(async row => {
      const existing = await host.read(fieldId, row.recordId);
      if (!Array.isArray(existing)) throw new Error('无法读取第 ' + row.rowNumber + ' 行的附件。');
      const existingTokens = new Set(existing.map(attachment => attachment.token));
      const remaining = row.attachments.filter(attachment => !existingTokens.has(attachment.token));
      if (remaining.length === 0) {
        row.written = true;
        return;
      }
      changed.push({ recordId: row.recordId, attachments: [...existing, ...remaining] });
    }));
  }
  return changed;
}

async function updateRows(host, fieldId, rows, writeMode) {
  const changed = writeMode === 'replace'
    ? rows.map(({ recordId, attachments }) => ({ recordId, attachments }))
    : await appendUpdates(host, fieldId, rows);
  if (!changed.length) return;
  const updated = await host.update(fieldId, changed);
  const updatedIds = new Set(Array.isArray(updated) ? updated : []);
  for (const row of rows) {
    if (updatedIds.has(row.recordId)) row.written = true;
  }
  if (rows.some(row => !row.written)) {
    throw new Error('部分记录写入结果未确认，可以重试本次上传。');
  }
}

export async function runImport(job, host, onProgress = () => {}, { fieldValidated = false } = {}) {
  const { fieldId, files, batchEnds, rows } = job;
  if (job.uncertainAdd) throw new Error('新增记录结果未确认，请先检查表格里的新增行。');

  const pendingNew = rows.filter(row => !row.recordId);
  const pendingExisting = rows.filter(row => row.recordId && !row.written);
  let remainingWriteBatches = countWriteBatches(pendingExisting.length, pendingNew.length);
  let written = rows.length - pendingExisting.length - pendingNew.length;
  const report = (stage, batchFiles = 0) => onProgress({
    stage,
    uploaded: job.uploaded,
    totalFiles: files.length,
    uploadedBytes: job.uploadedBytes,
    totalBytes: job.totalBytes,
    batchFiles,
    written,
    totalRows: rows.length,
    remainingUploadBatches: batchEnds.length - job.uploadedBatches,
    remainingWriteBatches,
  });

  if (!fieldValidated) await host.validateField(fieldId);
  while (job.uploaded < files.length) {
    const batch = files.slice(job.uploaded, batchEnds[job.uploadedBatches]);
    report('upload', batch.length);
    const tokens = await host.upload(batch.map(item => item.file));
    if (!Array.isArray(tokens) || tokens.length !== batch.length ||
        !tokens.every(token => typeof token === 'string' && token !== '')) {
      throw new Error('飞书未返回完整的文件凭证，可以重试本次上传。');
    }
    batch.forEach(({ file, rowIndex }, index) => {
      rows[rowIndex].attachments.push({
        name: file.name, size: file.size, type: mediaType(file), token: tokens[index], timeStamp: file.lastModified,
      });
      job.uploadedBytes += file.size;
    });
    job.uploaded += batch.length;
    job.uploadedBatches++;
  }

  report('write');
  await host.validateField(fieldId);
  if (pendingNew.length && pendingExisting.length) {
    await host.validateAppend?.(pendingNew[0].rowNumber);
  }
  for (let i = 0; i < pendingExisting.length; i += UPDATE_COUNT) {
    const batch = pendingExisting.slice(i, i + UPDATE_COUNT);
    await updateRows(host, fieldId, batch, job.writeMode);
    written += batch.length;
    remainingWriteBatches--;
    report('write');
  }

  for (let i = 0; i < pendingNew.length; i += UPDATE_COUNT) {
    const batch = pendingNew.slice(i, i + UPDATE_COUNT);
    await host.validateAppend?.(batch[0].rowNumber);
    job.uncertainAdd = true;
    let ids;
    try {
      ids = await host.add(fieldId, batch);
    } catch (cause) {
      throw new Error('新增记录结果未确认，请先检查表格里的新增行。', { cause });
    }
    if (!validIds(ids, batch.length)) throw new Error('新增记录结果未确认，请先检查表格里的新增行。');
    batch.forEach((row, index) => {
      row.recordId = ids[index];
      row.written = true;
    });
    job.uncertainAdd = false;
    written += batch.length;
    remainingWriteBatches--;
    report('write');
  }
  report('done');
}
