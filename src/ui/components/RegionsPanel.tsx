import React, { useEffect, useMemo, useRef, useState } from 'react';
import type * as pdfjsLib from 'pdfjs-dist';
import {
  FilePlus2,
  Image,
  Loader2,
  MapPin,
  MessageSquare,
  MessageSquarePlus,
  RefreshCw,
  ScanText,
  Sigma,
  Sparkles,
  Table2,
  X,
  ZoomIn,
} from 'lucide-react';
import type {
  PaperChatQuote,
  PaperLayout,
  PaperRecord,
  PaperRegion,
  ParseJobStatus,
} from '../../shared/types';
import type { HostCapabilitiesSummary, PaperReadHostBridge } from '../lib/mcp';
import { renderPdfRegionCrop } from '../lib/pdfCrop';

interface RegionsPanelProps {
  paper: PaperRecord;
  pdfDoc: pdfjsLib.PDFDocumentProxy | null;
  layout: PaperLayout | null;
  parseJob: ParseJobStatus | null;
  bridge: PaperReadHostBridge;
  caps: HostCapabilitiesSummary;
  onStartParse: (force?: boolean) => void;
  onJumpToRegion: (page: number, regionId: string) => void;
  onInsertToNotes: (markdownSnippet: string) => Promise<void>;
  onAskPaperChat?: (question: string, quote?: PaperChatQuote) => void;
  onToast: (msg: string) => void;
}

type GalleryFilter = 'visuals' | 'figure' | 'table' | 'formula';

const RegionPreviewThumb: React.FC<{
  paperId: string;
  region: PaperRegion;
  pdfDoc: pdfjsLib.PDFDocumentProxy | null;
  bridge: PaperReadHostBridge;
  onClick: () => void;
}> = ({ paperId, region, pdfDoc, bridge, onClick }) => {
  const holderRef = useRef<HTMLDivElement>(null);
  const [visible, setVisible] = useState(false);
  const [src, setSrc] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    const el = holderRef.current;
    if (!el) return;
    const io = new IntersectionObserver(
      (entries) => {
        if (entries.some((e) => e.isIntersecting)) {
          setVisible(true);
          io.disconnect();
        }
      },
      { rootMargin: '250px 0px' }
    );
    io.observe(el);
    return () => io.disconnect();
  }, []);

  useEffect(() => {
    if (!visible) return;
    let cancelled = false;
    setLoading(true);

    async function loadPreview() {
      // Primary: crop directly from loaded PDF canvas (zero MCP calls, renders multi-panel figures & tables cleanly!)
      if (pdfDoc && region.bbox.w > 0.01 && region.bbox.h > 0.01) {
        try {
          const url = await renderPdfRegionCrop({
            pdfDoc,
            cacheNamespace: paperId,
            pageNum: region.page,
            bbox: region.bbox,
            targetWidth: 720,
          });
          if (!cancelled) {
            setSrc(url);
            setLoading(false);
            return;
          }
        } catch {
          // fall through to saved region asset
        }
      }

      // Fallback: load saved image asset if present
      if (region.imageRelPath) {
        try {
          const res = await bridge.callTool<{ dataUri: string }>('app_read_asset', {
            base_dir: paperId,
            rel_path: region.imageRelPath,
          });
          if (!cancelled && res?.dataUri) {
            setSrc(res.dataUri);
          }
        } catch {
          // ignore
        }
      }
      if (!cancelled) setLoading(false);
    }

    loadPreview();
    return () => {
      cancelled = true;
    };
  }, [visible, pdfDoc, paperId, region.page, region.bbox, region.imageRelPath, bridge]);

  const isVisual =
    region.kind === 'figure' || region.kind === 'table' || region.kind === 'formula';
  if (!isVisual) return null;

  return (
      <div
        ref={holderRef}
        style={{
          width: '100%',
          minHeight: src ? undefined : 110,
          background: '#ffffff',
          borderBottom: '1px solid var(--border-2)',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          cursor: 'zoom-in',
          position: 'relative',
        }}
        onClick={onClick}
        title="点击放大查看高清整图/整表"
      >
        {src ? (
          <img
            src={src}
            alt={region.label || region.id}
            className="region-card-thumb"
          />
        ) : loading ? (
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            gap: 6,
            color: '#64748b',
            fontSize: 11.5,
          }}
        >
          <Loader2 size={14} className="spin" /> 正在裁切渲染预览...
        </div>
      ) : (
        <div style={{ color: '#94a3b8', fontSize: 11.5 }}>点击跳转至 p.{region.page} 查看</div>
      )}
    </div>
  );
};

export const RegionsPanel: React.FC<RegionsPanelProps> = ({
  paper,
  pdfDoc,
  layout,
  parseJob,
  bridge,
  caps,
  onStartParse,
  onJumpToRegion,
  onInsertToNotes,
  onAskPaperChat,
  onToast,
}) => {
  const [filter, setFilter] = useState<GalleryFilter>('visuals');
  const [lightboxRegion, setLightboxRegion] = useState<PaperRegion | null>(null);
  const [lightboxSrc, setLightboxSrc] = useState<string | null>(null);
  const [lightboxLoading, setLightboxLoading] = useState(false);
  const [galleryWidth, setGalleryWidth] = useState(420);
  const galleryRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const el = galleryRef.current;
    if (!el) return;
    const ro = new ResizeObserver((entries) => {
      const w = entries[0]?.contentRect?.width;
      if (typeof w === 'number' && w > 0) setGalleryWidth(w);
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const columnCount = galleryWidth >= 820 ? 3 : galleryWidth >= 460 ? 2 : 1;

  const isParsing =
    parseJob &&
    (parseJob.status === 'submitting' ||
      parseJob.status === 'pending' ||
      parseJob.status === 'running' ||
      parseJob.status === 'saving');

  const filteredRegions = useMemo(() => {
    if (!layout) return [];
    const list = layout.regions || [];
    if (filter === 'visuals') {
      return list.filter((r) => r.kind === 'figure' || r.kind === 'table');
    }
    return list.filter((r) => r.kind === filter);
  }, [layout, filter]);

  // Render crisp high-resolution crop when Lightbox opens
  useEffect(() => {
    if (!lightboxRegion) {
      setLightboxSrc(null);
      return;
    }
    let cancelled = false;
    setLightboxLoading(true);
    setLightboxSrc(null);

    async function loadHiRes() {
      if (pdfDoc && lightboxRegion!.bbox.w > 0.01 && lightboxRegion!.bbox.h > 0.01) {
        try {
          const url = await renderPdfRegionCrop({
            pdfDoc,
            cacheNamespace: paper.paperId,
            pageNum: lightboxRegion!.page,
            bbox: lightboxRegion!.bbox,
            targetWidth: 1500,
          });
          if (!cancelled) {
            setLightboxSrc(url);
            setLightboxLoading(false);
            return;
          }
        } catch {
          // fallback below
        }
      }
      if (lightboxRegion!.imageRelPath) {
        try {
          const res = await bridge.callTool<{ dataUri: string }>('app_read_asset', {
            base_dir: paper.paperId,
            rel_path: lightboxRegion!.imageRelPath,
          });
          if (!cancelled && res?.dataUri) setLightboxSrc(res.dataUri);
        } catch {
          // ignore
        }
      }
      if (!cancelled) setLightboxLoading(false);
    }

    loadHiRes();
    return () => {
      cancelled = true;
    };
  }, [lightboxRegion, pdfDoc, paper.paperId, bridge]);

  const handleInsertRegion = async (r: PaperRegion) => {
    const lines: string[] = [];
    const title = r.label || `${r.kind} (p.${r.page})`;
    lines.push(`### ${title} [p.${r.page}](paperread://jump?page=${r.page})`);
    if (r.imageRelPath) {
      lines.push(`![${title}](./${r.imageRelPath})`);
    }
    if (r.caption) {
      lines.push(`> ${r.caption}`);
    }
    if (r.kind === 'table' || r.kind === 'formula') {
      if (r.content) lines.push('', r.content);
    }
    await onInsertToNotes(lines.join('\n'));
    onToast(`已将 ${title} 插入 NOTES.md`);
  };

  const handleAskRegion = async (
    r: PaperRegion,
    mode: 'current' | 'new' | 'local' = 'current'
  ) => {
    const title = r.label || `${r.kind} (p.${r.page})`;
    const body = [r.caption, r.content].filter(Boolean).join('\n\n').slice(0, 1800);
    if (mode === 'local' || !caps.canSendMessage) {
      onAskPaperChat?.(
        `请详细解读 ${title} 的核心数据、实验结论与方法含义`,
        {
          page: r.page,
          text: body || title,
          regionId: r.id,
          regionLabel: title,
        }
      );
      return;
    }
    try {
      await bridge.sendMessageToChat(
        `请结合论文《${paper.title}》（\`${paper.paperId}#p${r.page}\`，区域 \`${r.id}\`）详细解读 **${title}** 的核心数据、实验结论与方法含义：\n\n${
          body || '(请参考该页图表区域)'
        }`,
        { target: mode }
      );
      onToast(
        mode === 'new'
          ? `已在新会话发送 ${title} 给反重力`
          : `已将 ${title} 发送到反重力对话`
      );
    } catch (err) {
      onToast(err instanceof Error ? err.message : String(err));
    }
  };

  if (!layout) {
    return (
      <div className="notes-editor-wrap">
        <div className="panel-header">
          <span style={{ fontWeight: 600, fontSize: 12.5 }}>表图与版面汇总</span>
        </div>
        <div className="empty-state">
          {isParsing ? (
            <>
              <Loader2 size={24} className="spin" style={{ color: 'var(--accent)' }} />
              <div style={{ fontWeight: 600, color: 'var(--text-1)' }}>
                {parseJob?.message || '正在调用百度 PaddleOCR 解析版面...'}
              </div>
              <div style={{ fontSize: 11.5, color: 'var(--text-3)' }}>
                解析结果将永久缓存到 source/layout.json 与 PAPER.md，可继续阅读无需等待。
              </div>
            </>
          ) : (
            <>
              <ScanText size={28} style={{ opacity: 0.5 }} />
              <div style={{ fontWeight: 600, color: 'var(--text-1)' }}>
                尚未解析本篇论文的版面结构
              </div>
              <div style={{ fontSize: 12, maxWidth: 300 }}>
                使用百度 AI Studio PaddleOCR 一键解析后，可自动归并多面板 Figure 与 Table 生成高清缩略图汇总，并支持文内图表引用一键跳转与跨栏续接识别。
              </div>
              {parseJob?.status === 'failed' && parseJob.error && (
                <div style={{ color: 'var(--danger)', fontSize: 11.5, maxWidth: 320 }}>
                  上次解析失败：{parseJob.error}
                </div>
              )}
              <button
                className="btn btn-primary"
                disabled={!paper.hasPdf}
                onClick={() => onStartParse(false)}
              >
                <ScanText size={13} /> 立即解析本篇版面
              </button>
            </>
          )}
        </div>
      </div>
    );
  }

  const s = layout.summary;

  return (
    <div className="notes-editor-wrap">
      <div className="panel-header" style={{ flexWrap: 'wrap', gap: 6 }}>
        <div className="segmented">
          <button
            className={filter === 'visuals' ? 'active' : ''}
            onClick={() => setFilter('visuals')}
          >
            表图 ({s.figures + s.tables})
          </button>
          <button
            className={filter === 'figure' ? 'active' : ''}
            onClick={() => setFilter('figure')}
          >
            <Image size={11} /> 图 ({s.figures})
          </button>
          <button
            className={filter === 'table' ? 'active' : ''}
            onClick={() => setFilter('table')}
          >
            <Table2 size={11} /> 表 ({s.tables})
          </button>
          <button
            className={filter === 'formula' ? 'active' : ''}
            onClick={() => setFilter('formula')}
          >
            <Sigma size={11} /> 公式 ({s.formulas})
          </button>
        </div>

        <button
          className="btn btn-ghost btn-icon btn-sm"
          disabled={Boolean(isParsing)}
          onClick={() => onStartParse(true)}
          title={`当前模型：${layout.model}，点击重新解析`}
        >
          {isParsing ? <Loader2 size={12} className="spin" /> : <RefreshCw size={12} />}
        </button>
      </div>

      {filteredRegions.length === 0 ? (
        <div className="empty-state">
          <div>当前分类下未识别到区域</div>
        </div>
      ) : (
        <div ref={galleryRef} className="gallery-scroll">
          <div className="gallery-masonry" style={{ columnCount }}>
            {filteredRegions.map((r) => (
              <div key={r.id} className="region-card">
                <RegionPreviewThumb
                  paperId={paper.paperId}
                  region={r}
                  pdfDoc={pdfDoc}
                  bridge={bridge}
                  onClick={() => setLightboxRegion(r)}
                />

                <div className="region-card-body">
                  <div
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'space-between',
                      gap: 4,
                      flexWrap: 'wrap',
                    }}
                  >
                    <div
                      style={{
                        display: 'flex',
                        alignItems: 'center',
                        gap: 4,
                        flexWrap: 'wrap',
                      }}
                    >
                      <button
                        className="page-cite-chip"
                        onClick={() => onJumpToRegion(r.page, r.id)}
                        title="跳转到原页并高亮该区域"
                      >
                        <MapPin size={11} />
                        {r.label || `${r.kind}`} · p.{r.page}
                      </button>
                      {r.captionPage && r.captionPage !== r.page && (
                        <span className="badge" style={{ fontSize: 10 }}>
                          题注 p.{r.captionPage}
                        </span>
                      )}
                    </div>

                    <div style={{ display: 'flex', gap: 1 }}>
                      {(r.kind === 'figure' || r.kind === 'table') && (
                        <button
                          className="btn btn-ghost btn-icon btn-sm"
                          onClick={() => setLightboxRegion(r)}
                          title="放大查看高清大图"
                        >
                          <ZoomIn size={13} />
                        </button>
                      )}
                      <button
                        className="btn btn-ghost btn-icon btn-sm"
                        onClick={() => handleInsertRegion(r)}
                        title="插入到 NOTES.md（带图/表与回跳页码）"
                      >
                        <FilePlus2 size={13} />
                      </button>
                      {caps.canSendMessage ? (
                        <>
                          <button
                            className="btn btn-ghost btn-icon btn-sm"
                            onClick={() => handleAskRegion(r, 'current')}
                            title="发给当前反重力对话解读"
                          >
                            <MessageSquare size={13} />
                          </button>
                          <button
                            className="btn btn-ghost btn-icon btn-sm"
                            onClick={() => handleAskRegion(r, 'new')}
                            title="在新会话发给反重力解读"
                          >
                            <MessageSquarePlus size={13} />
                          </button>
                        </>
                      ) : (
                        onAskPaperChat && (
                          <button
                            className="btn btn-ghost btn-icon btn-sm"
                            onClick={() => handleAskRegion(r, 'local')}
                            title="在 AI 随读问答中解读此表图"
                          >
                            <Sparkles size={13} />
                          </button>
                        )
                      )}
                    </div>
                  </div>

                  {r.caption && (
                    <div
                      className="region-card-caption"
                      style={{ cursor: 'pointer' }}
                      onClick={() => onJumpToRegion(r.page, r.id)}
                      title={r.caption}
                    >
                      {r.caption}
                    </div>
                  )}

                  {!r.caption && r.content && r.kind !== 'heading' && (
                    <div
                      className="region-card-caption"
                      style={{
                        cursor: 'pointer',
                        fontFamily: r.kind === 'formula' ? 'var(--font-mono)' : undefined,
                      }}
                      onClick={() => onJumpToRegion(r.page, r.id)}
                    >
                      {r.content
                        .replace(/<[^>]+>/g, ' ')
                        .replace(/\s+/g, ' ')
                        .slice(0, 180)}
                    </div>
                  )}
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* High-Resolution Lightbox Viewer */}
      {lightboxRegion && (
        <div
          className="modal-backdrop"
          onClick={() => setLightboxRegion(null)}
        >
          <div className="lightbox-card" onClick={(e) => e.stopPropagation()}>
            <div className="modal-header">
              <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                {lightboxRegion.label || lightboxRegion.id} · p.{lightboxRegion.page}
                {lightboxRegion.captionPage &&
                  lightboxRegion.captionPage !== lightboxRegion.page && (
                    <span className="badge">题注在 p.{lightboxRegion.captionPage}</span>
                  )}
              </span>
              <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                <button
                  className="btn btn-sm"
                  onClick={() => {
                    const target = lightboxRegion;
                    setLightboxRegion(null);
                    onJumpToRegion(target.page, target.id);
                  }}
                >
                  <MapPin size={12} /> 跳至原页
                </button>
                <button
                  className="btn btn-sm"
                  onClick={() => handleInsertRegion(lightboxRegion)}
                >
                  <FilePlus2 size={12} /> 插入笔记
                </button>
                {caps.canSendMessage ? (
                  <>
                    <button
                      className="btn btn-primary btn-sm"
                      onClick={() => {
                        const target = lightboxRegion;
                        setLightboxRegion(null);
                        void handleAskRegion(target, 'current');
                      }}
                    >
                      <MessageSquare size={12} /> 问反重力
                    </button>
                    <button
                      className="btn btn-sm"
                      onClick={() => {
                        const target = lightboxRegion;
                        setLightboxRegion(null);
                        void handleAskRegion(target, 'new');
                      }}
                    >
                      <MessageSquarePlus size={12} /> 新会话
                    </button>
                  </>
                ) : (
                  onAskPaperChat && (
                    <button
                      className="btn btn-primary btn-sm"
                      onClick={() => {
                        const target = lightboxRegion;
                        setLightboxRegion(null);
                        void handleAskRegion(target, 'local');
                      }}
                    >
                      <Sparkles size={12} /> AI 解读
                    </button>
                  )
                )}
                <button
                  className="btn btn-ghost btn-icon btn-sm"
                  onClick={() => setLightboxRegion(null)}
                >
                  <X size={15} />
                </button>
              </div>
            </div>

            <div className="lightbox-image-wrap">
              {lightboxLoading ? (
                <div className="empty-state">
                  <Loader2 size={22} className="spin" />
                  <div>正在渲染高清视图...</div>
                </div>
              ) : lightboxSrc ? (
                <img src={lightboxSrc} alt={lightboxRegion.label || lightboxRegion.id} />
              ) : (
                <div className="empty-state">无法渲染预览图，可点击右上角「跳至原页」查看</div>
              )}
            </div>

            {lightboxRegion.caption && (
              <div className="lightbox-caption">{lightboxRegion.caption}</div>
            )}
          </div>
        </div>
      )}
    </div>
  );
};
