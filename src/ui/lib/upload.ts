import type { DuplicateResolutionMode, ImportResult } from '../../shared/types';
import type { PaperReadHostBridge } from './mcp';

const UPLOAD_CHUNK_BYTES = 360_000;
const MAX_UPLOAD_PDF_BYTES = 150 * 1024 * 1024; // 150 MiB safety cap

function uint8ArrayToBase64(bytes: Uint8Array): string {
  let binary = '';
  const step = 0x8000;
  for (let i = 0; i < bytes.length; i += step) {
    const slice = bytes.subarray(i, i + step);
    binary += String.fromCharCode(...slice);
  }
  return btoa(binary);
}

export interface ChunkedUploadResult extends ImportResult {
  uploadId?: string;
}

export async function uploadPdfChunked(
  bridge: PaperReadHostBridge,
  file: File,
  options: {
    targetPaperId?: string;
    topic?: string;
    tags?: string[];
    onDuplicate?: DuplicateResolutionMode;
  } = {},
  onProgress?: (pct: number) => void
): Promise<ChunkedUploadResult> {
  const arrayBuf = await file.arrayBuffer();
  const bytes = new Uint8Array(arrayBuf);
  if (bytes.byteLength < 64) {
    throw new Error('所选 PDF 文件为空或已损坏（少于 64 字节）。');
  }
  if (bytes.byteLength > MAX_UPLOAD_PDF_BYTES) {
    const mb = (bytes.byteLength / (1024 * 1024)).toFixed(1);
    throw new Error(`PDF 文件过大（${mb} MB，单文件上限 150 MB），请压缩或拆分后再导入。`);
  }

  const totalChunks = Math.max(1, Math.ceil(bytes.byteLength / UPLOAD_CHUNK_BYTES));
  onProgress?.(5);

  const startRes = await bridge.callTool<{ upload_id: string }>('app_upload_pdf_start', {
    filename: file.name,
    total_bytes: bytes.byteLength,
    total_chunks: totalChunks,
  });
  const uploadId = startRes.upload_id;

  const concurrency = 4;
  let completed = 0;
  for (let start = 0; start < totalChunks; start += concurrency) {
    const batch: Promise<void>[] = [];
    for (let idx = start; idx < Math.min(start + concurrency, totalChunks); idx++) {
      const slice = bytes.subarray(
        idx * UPLOAD_CHUNK_BYTES,
        Math.min((idx + 1) * UPLOAD_CHUNK_BYTES, bytes.byteLength)
      );
      const b64 = uint8ArrayToBase64(slice);
      batch.push(
        bridge
          .callTool('app_upload_pdf_chunk', {
            upload_id: uploadId,
            chunk_index: idx,
            data_base64: b64,
          })
          .then(() => {
            completed++;
            onProgress?.(Math.round(10 + (completed / totalChunks) * 75));
          })
      );
    }
    await Promise.all(batch);
  }

  onProgress?.(90);
  const finishRes = await bridge.callTool<ChunkedUploadResult>('app_upload_pdf_finish', {
    upload_id: uploadId,
    target_paper_id: options.targetPaperId,
    topic: options.topic,
    tags: options.tags,
    on_duplicate: options.onDuplicate || 'auto',
  });
  onProgress?.(100);
  return finishRes;
}
