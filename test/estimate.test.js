import assert from 'node:assert/strict';
import test from 'node:test';
import { estimateBeforeUpload, createRemainingEstimate, formatDuration, formatEstimate } from '../src/estimate.js';

test('同样一万个文件，按总大小、传输批次和写表批次估算', () => {
  const photos = { uploadBytes: 10e9, uploadBatches: 500, writeBatches: 100 };
  const videos = { uploadBytes: 800e9, uploadBatches: 10_000, writeBatches: 100 };
  const photoRange = estimateBeforeUpload(photos);
  const videoRange = estimateBeforeUpload(videos);
  assert.ok(photoRange[0] > photos.uploadBytes / 6e6);
  assert.ok(videoRange[0] > photoRange[1]);
  assert.ok(estimateBeforeUpload({ ...photos, uploadBatches: 1_000 })[0] > photoRange[0]);
  assert.ok(estimateBeforeUpload({ ...photos, writeBatches: 5 })[1] < photoRange[1]);
  assert.match(formatEstimate(videoRange), /天/);
});

test('根据已确认的上传和写入分别校正剩余时间，重试只计本次确认', () => {
  const initial = {
    stage: 'upload', totalBytes: 100e6, uploadedBytes: 0,
    remainingUploadBatches: 10, remainingWriteBatches: 4,
  };
  const uploadedHalf = { ...initial, uploadedBytes: 50e6, remainingUploadBatches: 5 };
  const fast = createRemainingEstimate();
  const slow = createRemainingEstimate();
  assert.deepEqual(fast(initial, 0), slow(initial, 0));
  const fastHalf = fast(uploadedHalf, 8);
  assert.ok(slow(uploadedHalf, 45)[0] > fastHalf[1]);
  const retry = createRemainingEstimate();
  const fresh = createRemainingEstimate();
  assert.deepEqual(retry(uploadedHalf, 60_000), fresh(uploadedHalf, 0));
  const nextBatch = { ...uploadedHalf, uploadedBytes: 60e6, remainingUploadBatches: 4 };
  assert.deepEqual(retry(nextBatch, 60_002), fresh(nextBatch, 2));

  const write = { ...initial, stage: 'write', uploadedBytes: 100e6, remainingUploadBatches: 0 };
  assert.deepEqual(fast(write, 30), slow(write, 90));
  const writtenHalf = { ...write, remainingWriteBatches: 2 };
  assert.ok(fast(writtenHalf, 50)[0] > slow(writtenHalf, 94)[1]);
});

test('任务用时保留分钟内的秒数，估算区间仍按分钟显示', () => {
  assert.equal(formatDuration(119.2), '1 分钟 59 秒');
  assert.equal(formatEstimate([62, 130]), '2 分钟 至 3 分钟');
});
