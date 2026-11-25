function estimateStages({ uploadBytes, uploadBatches, writeBatches }) {
  return {
    // Initial rates span the earlier mixed-media and video tests. Batch times are planning allowances.
    upload: [uploadBytes / 6e6 + uploadBatches * 0.5, uploadBytes / 3e6 + uploadBatches * 2],
    write: [writeBatches * 2, writeBatches * 8],
  };
}

const midpoint = ([low, high]) => (low + high) / 2;

export function estimateBeforeUpload(work) {
  const { upload, write } = estimateStages(work);
  return [upload[0] + write[0] + 2, upload[1] + write[1] + 6];
}

export function createRemainingEstimate() {
  let phase;
  let phaseStarted;
  let initialWork;
  return (progress, nowSeconds) => {
    const { stage, totalBytes, uploadedBytes, remainingUploadBatches, remainingWriteBatches } = progress;
    const { upload, write } = estimateStages({
      uploadBytes: totalBytes - uploadedBytes,
      uploadBatches: remainingUploadBatches,
      writeBatches: remainingWriteBatches,
    });
    const uploading = stage === 'upload';
    const remaining = midpoint(uploading ? upload : write);
    if (phase !== stage) {
      phase = stage;
      phaseStarted = nowSeconds;
      initialWork = remaining;
    }
    const completed = initialWork - remaining;
    if (completed <= 0) {
      return upload.map((seconds, index) => seconds + write[index]);
    }

    // A few seconds of baseline weight keep one small batch from dominating the estimate.
    const rateAdjustment = (nowSeconds - phaseStarted + 4) / (completed + 4);
    const seconds = remaining * rateAdjustment + (uploading ? midpoint(write) : 0);
    return [seconds, seconds];
  };
}

export function formatDuration(seconds) {
  const total = Math.round(seconds);
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor(total / 60) % 60;
  if (hours >= 24) {
    const days = Math.floor(hours / 24);
    return `${days} 天` + (hours % 24 ? ` ${hours % 24} 小时` : '');
  }
  if (hours) return `${hours} 小时` + (minutes ? ` ${minutes} 分钟` : '');
  if (minutes) return `${minutes} 分钟` + (total % 60 ? ` ${total % 60} 秒` : '');
  return `${Math.max(1, total)} 秒`;
}

export function formatEstimate([low, high]) {
  const approximate = seconds => {
    const unit = seconds < 60 ? 5 : seconds < 86400 ? 60 : 3600;
    return formatDuration(Math.ceil(Math.max(seconds, 1) / unit) * unit);
  };
  const start = approximate(low);
  const end = approximate(high);
  return start === end ? start : `${start} 至 ${end}`;
}
