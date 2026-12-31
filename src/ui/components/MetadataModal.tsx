import React, { useRef, useState } from 'react';
import { Languages, Loader2, RefreshCw, Sparkles, Upload, X } from 'lucide-react';
import type { PaperRecord, ReadingState } from '../../shared/types';
import type { PaperReadHostBridge } from '../lib/mcp';
import { uploadPdfChunked } from '../lib/upload';

interface MetadataModalProps {
  paper: PaperRecord;
  topics: string[];
  bridge: PaperReadHostBridge;
  onClose: () => void;
  onUpdated: (paper: PaperRecord, message: string) => void;
}

export const MetadataModal: React.FC<MetadataModalProps> = ({
  paper,
  topics,
  bridge,
  onClose,
  onUpdated,
}) => {
  const [title, setTitle] = useState(paper.title);
  const [titleZh, setTitleZh] = useState(paper.titleZh || '');
  const [authorsRaw, setAuthorsRaw] = useState(paper.authors.join(', '));
  const [yearRaw, setYearRaw] = useState(paper.year ? String(paper.year) : '');
  const [venue, setVenue] = useState(paper.venue);
  const [doi, setDoi] = useState(paper.doi);
  const [arxivId, setArxivId] = useState(paper.arxivId);
  const [impactFactorRaw, setImpactFactorRaw] = useState(
    typeof paper.impactFactor === 'number' ? String(paper.impactFactor) : ''
  );
  const [journalMetrics, setJournalMetrics] = useState(paper.journalMetrics || null);
  const [topic, setTopic] = useState(paper.topic);
  const [tagsRaw, setTagsRaw] = useState(paper.tags.join(', '));
  const [state, setState] = useState<ReadingState>(paper.state);

  const [busy, setBusy] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [translatingTitle, setTranslatingTitle] = useState(false);
  const [autoTagging, setAutoTagging] = useState(false);
  const [uploadPct, setUploadPct] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const authors = authorsRaw
        .split(/[,，;]/)
        .map((s) => s.trim())
        .filter(Boolean);
      const tags = tagsRaw
        .split(/[,，\s]+/)
        .map((s) => s.trim())
        .filter(Boolean);
      const parsedYear = yearRaw.trim() ? Number.parseInt(yearRaw.trim(), 10) : null;
      const parsedIf = impactFactorRaw.trim()
        ? Number.parseFloat(impactFactorRaw.trim())
        : null;
      const nextIf =
        parsedIf !== null && Number.isFinite(parsedIf) ? parsedIf : null;

      const res = await bridge.callTool<{ paper: PaperRecord }>(
        'update_paper_metadata',
        {
          paper_id: paper.paperId,
          title: title.trim() || paper.title,
          title_zh: titleZh.trim(),
          authors,
          year: Number.isNaN(parsedYear as number) ? null : parsedYear,
          venue: venue.trim(),
          doi: doi.trim(),
          arxiv_id: arxivId.trim(),
          impact_factor: nextIf,
          topic: topic.trim(),
          tags,
          state,
        }
      );
      onUpdated(res.paper, `已更新「${res.paper.title}」的元数据`);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const handleAutoTag = async () => {
    setAutoTagging(true);
    setError(null);
    try {
      const res = await bridge.callTool<{
        paper: PaperRecord;
        tags: string[];
        updated: boolean;
      }>('app_auto_tag_papers', {
        paper_id: paper.paperId,
        force: true,
        preview_only: true,
        title_override: title.trim() || undefined,
      });
      if (res?.tags?.length) {
        setTagsRaw(res.tags.join(', '));
      } else {
        setError('未能从本文提取到合适标签，请手动填写。');
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setAutoTagging(false);
    }
  };

  const handleRefreshOnline = async () => {
    setRefreshing(true);
    setError(null);
    try {
      const res = await bridge.callTool<{ paper: PaperRecord }>(
        'refresh_paper_metadata',
        {
          paper_id: paper.paperId,
          doi: doi.trim() || undefined,
          arxiv_id: arxivId.trim() || undefined,
          title: title.trim() || undefined,
        }
      );
      const p = res.paper;
      setTitle(p.title);
      setAuthorsRaw(p.authors.join(', '));
      setYearRaw(p.year ? String(p.year) : '');
      setVenue(p.venue);
      setDoi(p.doi);
      setArxivId(p.arxivId);
      setImpactFactorRaw(typeof p.impactFactor === 'number' ? String(p.impactFactor) : '');
      setJournalMetrics(p.journalMetrics || null);
      onUpdated(p, `已联网补全「${p.title}」的元数据`);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setRefreshing(false);
    }
  };

  const handleTranslateTitle = async () => {
    setTranslatingTitle(true);
    setError(null);
    try {
      const res = await bridge.callTool<{
        paper?: PaperRecord;
        titleZh?: string;
      }>('app_translate_paper_title', {
        paper_id: paper.paperId,
        force: true,
        preview_only: true,
        title_override: title.trim() || undefined,
      });
      const nextZh = res?.titleZh ?? res?.paper?.titleZh;
      if (nextZh) {
        setTitleZh(nextZh);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setTranslatingTitle(false);
    }
  };

  const handleAttachPdf = async (file: File) => {
    setUploadPct(1);
    setError(null);
    try {
      const res = await uploadPdfChunked(
        bridge,
        file,
        { targetPaperId: paper.paperId },
        (pct) => setUploadPct(pct)
      );
      if (res.paper) {
        onUpdated(res.paper, res.message);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setUploadPct(null);
    }
  };

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div
        className="modal-card"
        style={{ width: 'min(540px, calc(100vw - 24px))' }}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="modal-header">
          <span>编辑论文元数据与 PDF</span>
          <button className="btn btn-ghost btn-icon btn-sm" onClick={onClose}>
            <X size={15} />
          </button>
        </div>

        <form className="modal-form" onSubmit={handleSave}>
          <div className="modal-body">
            <div
              style={{
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                flexWrap: 'wrap',
                gap: 8,
                padding: '8px 10px',
                background: 'var(--bg-2)',
                borderRadius: 8,
              }}
            >
              <span style={{ fontSize: 12, color: 'var(--text-2)' }}>
                {paper.hasPdf
                  ? `当前 PDF：${paper.pdfFilename}（${paper.pageCount} 页）`
                  : '当前缺少有效 PDF 文件'}
              </span>
              <div style={{ display: 'flex', gap: 6 }}>
                <input
                  ref={fileRef}
                  type="file"
                  accept="application/pdf,.pdf"
                  style={{ display: 'none' }}
                  onChange={(e) => {
                    const f = e.target.files?.[0];
                    if (f) handleAttachPdf(f);
                  }}
                />
                <button
                  type="button"
                  className="btn btn-sm"
                  disabled={uploadPct !== null}
                  onClick={() => fileRef.current?.click()}
                >
                  {uploadPct !== null ? (
                    <>
                      <Loader2 size={12} className="spin" /> {uploadPct}%
                    </>
                  ) : (
                    <>
                      <Upload size={12} /> {paper.hasPdf ? '替换 PDF' : '补挂 PDF'}
                    </>
                  )}
                </button>
                <button
                  type="button"
                  className="btn btn-primary btn-sm"
                  disabled={refreshing}
                  onClick={handleRefreshOnline}
                  title="按 DOI / arXiv ID / 标题联网补全标题、作者与期刊"
                >
                  {refreshing ? (
                    <Loader2 size={12} className="spin" />
                  ) : (
                    <RefreshCw size={12} />
                  )}
                  联网重拉元数据
                </button>
              </div>
            </div>

            <div>
              <label className="field-label">论文标题（原文）</label>
              <input
                className="input"
                value={title}
                onChange={(e) => setTitle(e.target.value)}
              />
            </div>

            <div>
              <div
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  marginBottom: 4,
                }}
              >
                <label className="field-label" style={{ marginBottom: 0 }}>
                  中文标题
                </label>
                <button
                  type="button"
                  className="btn btn-ghost btn-sm"
                  disabled={translatingTitle}
                  onClick={handleTranslateTitle}
                  title="使用当前翻译引擎自动翻译标题"
                >
                  {translatingTitle ? (
                    <Loader2 size={11} className="spin" />
                  ) : (
                    <Languages size={11} />
                  )}
                  {titleZh.trim() ? '重新翻译' : '一键翻译'}
                </button>
              </div>
              <input
                className="input"
                value={titleZh}
                onChange={(e) => setTitleZh(e.target.value)}
                placeholder="可自动翻译或手动润色中文标题"
              />
            </div>

            <div>
              <label className="field-label">作者（逗号分隔）</label>
              <input
                className="input"
                value={authorsRaw}
                onChange={(e) => setAuthorsRaw(e.target.value)}
              />
            </div>

            <div className="form-grid-3">
              <div>
                <label className="field-label">年份</label>
                <input
                  className="input"
                  value={yearRaw}
                  onChange={(e) => setYearRaw(e.target.value)}
                  placeholder="2025"
                />
              </div>
              <div>
                <label className="field-label">期刊 / 会议</label>
                <input
                  className="input"
                  value={venue}
                  onChange={(e) => setVenue(e.target.value)}
                />
              </div>
              <div>
                <label className="field-label">影响因子 (IF)</label>
                <input
                  className="input"
                  value={impactFactorRaw}
                  onChange={(e) => setImpactFactorRaw(e.target.value)}
                  placeholder="如 13.3"
                />
              </div>
            </div>

            {journalMetrics &&
              (journalMetrics.casZone ||
                journalMetrics.jcrZone ||
                journalMetrics.ccf ||
                journalMetrics.coreBadges?.length ||
                journalMetrics.warning) && (
                <div style={{ display: 'flex', flexWrap: 'wrap', gap: 5, alignItems: 'center' }}>
                  <span style={{ fontSize: 11.5, color: 'var(--text-3)' }}>EasyScholar 指标：</span>
                  {journalMetrics.casZone && (
                    <span className="badge metric-badge-rank">{journalMetrics.casZone}</span>
                  )}
                  {journalMetrics.casTop && <span className="badge metric-badge-top">Top</span>}
                  {journalMetrics.jcrZone && (
                    <span className="badge metric-badge-rank">{journalMetrics.jcrZone}</span>
                  )}
                  {journalMetrics.ccf && (
                    <span className="badge metric-badge-rank">{journalMetrics.ccf}</span>
                  )}
                  {journalMetrics.coreBadges?.map((b) => (
                    <span key={b} className="badge">
                      {b}
                    </span>
                  ))}
                  {journalMetrics.warning && (
                    <span className="badge metric-badge-warn">预警: {journalMetrics.warning}</span>
                  )}
                </div>
              )}

            <div className="form-grid-2">
              <div>
                <label className="field-label">DOI</label>
                <input
                  className="input"
                  value={doi}
                  onChange={(e) => setDoi(e.target.value)}
                  placeholder="10.1172/JCI186889"
                />
              </div>
              <div>
                <label className="field-label">arXiv ID</label>
                <input
                  className="input"
                  value={arxivId}
                  onChange={(e) => setArxivId(e.target.value)}
                  placeholder="1706.03762"
                />
              </div>
            </div>

            <div className="form-grid-3">
              <div>
                <label className="field-label">主题文件夹</label>
                <input
                  className="input"
                  list="meta-topics-list"
                  value={topic}
                  onChange={(e) => setTopic(e.target.value)}
                />
                <datalist id="meta-topics-list">
                  {topics.map((t) => (
                    <option key={t} value={t} />
                  ))}
                </datalist>
              </div>
              <div>
                <div
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    marginBottom: 4,
                  }}
                >
                  <label className="field-label" style={{ marginBottom: 0 }}>
                    标签
                  </label>
                  <button
                    type="button"
                    className="btn btn-ghost btn-sm"
                    style={{ height: 20, padding: '0 5px', fontSize: 11 }}
                    disabled={autoTagging || busy}
                    onClick={handleAutoTag}
                    title="结合 AI 与原文关键词自动生成标签（优先复用文库已有标签）"
                  >
                    {autoTagging ? (
                      <Loader2 size={10} className="spin" />
                    ) : (
                      <Sparkles size={10} />
                    )}
                    自动
                  </button>
                </div>
                <input
                  className="input"
                  value={tagsRaw}
                  onChange={(e) => setTagsRaw(e.target.value)}
                  placeholder="逗号分隔"
                />
              </div>
              <div>
                <label className="field-label">阅读状态</label>
                <select
                  className="select"
                  value={state}
                  onChange={(e) => setState(e.target.value as ReadingState)}
                >
                  <option value="unread">未读</option>
                  <option value="reading">精读中</option>
                  <option value="done">已读完</option>
                </select>
              </div>
            </div>

            {error && <div style={{ color: 'var(--danger)', fontSize: 12 }}>{error}</div>}
          </div>

          <div className="modal-footer">
            <button type="button" className="btn" onClick={onClose} disabled={busy}>
              取消
            </button>
            <button type="submit" className="btn btn-primary" disabled={busy}>
              {busy ? '保存中...' : '保存修改'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};
