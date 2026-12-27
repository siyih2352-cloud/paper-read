import React, { useRef, useState } from 'react';
import { AlertTriangle, Loader2, Upload, X } from 'lucide-react';
import type {
  DuplicateResolutionMode,
  ImportResult,
  PaperRecord,
} from '../../shared/types';
import type { PaperReadHostBridge } from '../lib/mcp';
import { uploadPdfChunked, type ChunkedUploadResult } from '../lib/upload';

interface ImportModalProps {
  topics: string[];
  defaultTopic: string;
  bridge: PaperReadHostBridge;
  onClose: () => void;
  onImported: (paper: PaperRecord, message: string) => void;
}

const MATCH_REASON_TEXT: Record<string, string> = {
  doi: 'DOI 相同',
  arxiv: 'arXiv ID 相同',
  pdf_hash: 'PDF 文件完全一致',
  title: '标题高度相似',
};

export const ImportModal: React.FC<ImportModalProps> = ({
  topics,
  defaultTopic,
  bridge,
  onClose,
  onImported,
}) => {
  const [tab, setTab] = useState<'id' | 'upload' | 'path'>('id');
  const [identifier, setIdentifier] = useState('');
  const [localPath, setLocalPath] = useState('');
  const [topic, setTopic] = useState(defaultTopic);
  const [tagsRaw, setTagsRaw] = useState('');
  const [selectedFile, setSelectedFile] = useState<File | null>(null);
  const [dragover, setDragover] = useState(false);
  const [busy, setBusy] = useState(false);
  const [progress, setProgress] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [conflict, setConflict] = useState<{
    existingPaper: PaperRecord;
    matchReason?: string;
    message: string;
    uploadId?: string;
  } | null>(null);

  const fileInputRef = useRef<HTMLInputElement>(null);

  const parseTags = () =>
    tagsRaw
      .split(/[,，\s]+/)
      .map((s) => s.trim())
      .filter(Boolean);

  const handleImportResult = (res: ChunkedUploadResult) => {
    if (res.status === 'duplicate_conflict' && res.existingPaper) {
      setConflict({
        existingPaper: res.existingPaper,
        matchReason: res.matchReason,
        message: res.message,
        uploadId: res.uploadId,
      });
      return;
    }
    if (res.paper) {
      onImported(res.paper, res.message);
    }
  };

  const runImport = async (onDuplicate: DuplicateResolutionMode = 'auto') => {
    setError(null);
    setBusy(true);
    setProgress(null);
    try {
      const tags = parseTags();

      if (tab === 'upload' && conflict?.uploadId && onDuplicate !== 'auto') {
        const res = await bridge.callTool<ChunkedUploadResult>('app_upload_pdf_finish', {
          upload_id: conflict.uploadId,
          topic: topic.trim(),
          tags,
          on_duplicate: onDuplicate,
        });
        setConflict(null);
        handleImportResult(res);
        return;
      }

      if (tab === 'id') {
        const raw = identifier.trim();
        if (!raw) throw new Error('请输入 arXiv ID、arXiv 链接或 DOI');
        const isDoi = /^10\.\d{4,9}\//i.test(raw) || /doi\.org\//i.test(raw);
        const args: Record<string, unknown> = {
          topic: topic.trim(),
          tags,
          on_duplicate: onDuplicate,
        };
        if (isDoi) args.doi = raw;
        else args.arxiv_id = raw;

        const res = await bridge.callTool<ImportResult>('import_paper', args);
        setConflict(null);
        handleImportResult(res);
      } else if (tab === 'path') {
        const p = localPath.trim();
        if (!p) throw new Error('请输入本地 PDF 文件的绝对路径');
        const res = await bridge.callTool<ImportResult>('import_paper', {
          local_pdf_path: p,
          topic: topic.trim(),
          tags,
          on_duplicate: onDuplicate,
        });
        setConflict(null);
        handleImportResult(res);
      } else {
        if (!selectedFile) throw new Error('请先选择或拖拽一个 PDF 文件');
        const res = await uploadPdfChunked(
          bridge,
          selectedFile,
          {
            topic: topic.trim(),
            tags,
            onDuplicate,
          },
          (pct) => setProgress(pct)
        );
        setConflict(null);
        handleImportResult(res);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
      setProgress(null);
    }
  };

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    runImport('auto');
  };

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal-card" onClick={(e) => e.stopPropagation()}>
        <div className="modal-header">
          <span>导入论文到 PaperRead</span>
          <button className="btn btn-ghost btn-icon btn-sm" onClick={onClose}>
            <X size={15} />
          </button>
        </div>

        <form className="modal-form" onSubmit={handleSubmit}>
          <div className="modal-body">
            <div className="segmented" style={{ alignSelf: 'flex-start' }}>
              <button
                type="button"
                className={tab === 'id' ? 'active' : ''}
                onClick={() => {
                  setTab('id');
                  setConflict(null);
                }}
              >
                arXiv / DOI
              </button>
              <button
                type="button"
                className={tab === 'upload' ? 'active' : ''}
                onClick={() => {
                  setTab('upload');
                  setConflict(null);
                }}
              >
                拖拽本地 PDF
              </button>
              <button
                type="button"
                className={tab === 'path' ? 'active' : ''}
                onClick={() => {
                  setTab('path');
                  setConflict(null);
                }}
              >
                本地文件路径
              </button>
            </div>

            {tab === 'id' && (
              <div>
                <label className="field-label">arXiv ID / 链接 或 DOI</label>
                <input
                  className="input"
                  placeholder="例如：1706.03762、https://arxiv.org/abs/2305.10601 或 10.1172/JCI186889"
                  value={identifier}
                  onChange={(e) => setIdentifier(e.target.value)}
                  autoFocus
                />
                <div className="field-hint">
                  自动抓取标题、作者、年份与摘要，下载开放 PDF 并生成初始 NOTES.md 模板。
                </div>
              </div>
            )}

            {tab === 'upload' && (
              <div>
                <input
                  ref={fileInputRef}
                  type="file"
                  accept="application/pdf,.pdf"
                  style={{ display: 'none' }}
                  onChange={(e) => {
                    setSelectedFile(e.target.files?.[0] || null);
                    setConflict(null);
                  }}
                />
                <div
                  className={`dropzone ${dragover ? 'dragover' : ''}`}
                  onClick={() => fileInputRef.current?.click()}
                  onDragOver={(e) => {
                    e.preventDefault();
                    setDragover(true);
                  }}
                  onDragLeave={() => setDragover(false)}
                  onDrop={(e) => {
                    e.preventDefault();
                    setDragover(false);
                    const file = e.dataTransfer.files?.[0];
                    if (file) {
                      setSelectedFile(file);
                      setConflict(null);
                    }
                  }}
                >
                  <Upload size={20} style={{ marginBottom: 6 }} />
                  <div style={{ fontWeight: 500 }}>
                    {selectedFile
                      ? `已选择：${selectedFile.name} (${(
                          selectedFile.size /
                          1024 /
                          1024
                        ).toFixed(2)} MB)`
                      : '点击选择或将 PDF 拖拽到此处（支持分块上传大文件）'}
                  </div>
                  <div className="field-hint" style={{ marginTop: 4 }}>
                    自动识别首页 DOI / arXiv / 标题并联网补全元数据；若库中已有同篇缺 PDF 条目会自动补挂不重复建项。
                  </div>
                </div>
              </div>
            )}

            {tab === 'path' && (
              <div>
                <label className="field-label">本地 PDF 绝对路径</label>
                <input
                  className="input"
                  placeholder="/Users/.../Downloads/paper.pdf"
                  value={localPath}
                  onChange={(e) => setLocalPath(e.target.value)}
                  autoFocus
                />
              </div>
            )}

            <div className="form-grid-2">
              <div>
                <label className="field-label">主题文件夹（可选）</label>
                <input
                  className="input"
                  list="paperread-topics-list"
                  placeholder="例如：llm/attention"
                  value={topic}
                  onChange={(e) => setTopic(e.target.value)}
                />
                <datalist id="paperread-topics-list">
                  {topics.map((t) => (
                    <option key={t} value={t} />
                  ))}
                </datalist>
              </div>
              <div>
                <label className="field-label">标签（逗号分隔，可选）</label>
                <input
                  className="input"
                  placeholder="transformer, survey"
                  value={tagsRaw}
                  onChange={(e) => setTagsRaw(e.target.value)}
                />
              </div>
            </div>

            {conflict && (
              <div
                style={{
                  border: '1px solid var(--warning)',
                  background: 'color-mix(in srgb, var(--warning) 10%, transparent)',
                  borderRadius: 8,
                  padding: '10px 12px',
                  display: 'flex',
                  flexDirection: 'column',
                  gap: 8,
                }}
              >
                <div
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    gap: 6,
                    fontWeight: 600,
                    color: 'var(--warning)',
                    fontSize: 12.5,
                  }}
                >
                  <AlertTriangle size={14} />
                  检测到重复条目（
                  {MATCH_REASON_TEXT[conflict.matchReason || ''] || conflict.matchReason}）
                </div>
                <div style={{ fontSize: 12 }}>
                  <strong>{conflict.existingPaper.title}</strong>
                  <div style={{ color: 'var(--text-2)', fontSize: 11, marginTop: 2 }}>
                    {conflict.existingPaper.paperId} ·{' '}
                    {conflict.existingPaper.hasPdf
                      ? `已有 PDF (${conflict.existingPaper.pageCount} 页)`
                      : '尚无 PDF'}
                  </div>
                </div>
                <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
                  <button
                    type="button"
                    className="btn btn-primary btn-sm"
                    disabled={busy}
                    onClick={() => runImport('replace')}
                  >
                    替换原 PDF 并合并元数据
                  </button>
                  <button
                    type="button"
                    className="btn btn-sm"
                    disabled={busy}
                    onClick={() =>
                      onImported(
                        conflict.existingPaper,
                        `已直接打开已有条目「${conflict.existingPaper.title}」`
                      )
                    }
                  >
                    直接打开已有条目
                  </button>
                  <button
                    type="button"
                    className="btn btn-ghost btn-sm"
                    disabled={busy}
                    onClick={() => runImport('force_new')}
                  >
                    仍作为新条目导入
                  </button>
                </div>
              </div>
            )}

            {error && <div style={{ color: 'var(--danger)', fontSize: 12 }}>{error}</div>}
          </div>

          <div className="modal-footer">
            <button type="button" className="btn" onClick={onClose} disabled={busy}>
              取消
            </button>
            <button type="submit" className="btn btn-primary" disabled={busy}>
              {busy ? (
                <>
                  <Loader2 size={13} className="spin" />{' '}
                  {progress !== null
                    ? `上传并识别中 (${progress}%)...`
                    : '正在识别并建索引...'}
                </>
              ) : (
                '导入论文'
              )}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};
