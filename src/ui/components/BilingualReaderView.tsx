import React, { useEffect, useMemo, useRef, useState } from 'react';
import type * as pdfjsLib from 'pdfjs-dist';
import {
  AlertCircle,
  ArrowUpRight,
  Check,
  Copy,
  FilePlus2,
  Loader2,
  RotateCw,
  Sparkles,
} from 'lucide-react';
import type {
  OverlayFontFamily,
  PaperChatQuote,
  PaperLayout,
  PaperOverlayBlock,
  PaperRegion,
} from '../../shared/types';
import { resolveOverlayFontStack } from '../../shared/overlay-layout';
import { formatFigureDisplayLabel } from '../../shared/figure-label';
import { renderPdfRegionCrop } from '../lib/pdfCrop';
import type { ResolvedPaperTheme } from './PdfTranslationOverlay';

export interface BilingualPendingUnit {
  logicalId: string;
  page: number;
  order: number;
  kind: 'heading' | 'paragraph' | 'caption';
  headingLevel?: 1 | 2 | 3;
  sourceText: string;
  regionId?: string;
  status: 'pending' | 'running' | 'failed';
  error?: string;
}

interface BilingualVisualCardProps {
  pdfDoc: pdfjsLib.PDFDocumentProxy;
  paperId: string;
  region: PaperRegion;
  captionTranslation?: string;
  onJumpToPage: (page: number, regionId?: string) => void;
}

const BilingualVisualCard: React.FC<BilingualVisualCardProps> = React.memo(
  ({ pdfDoc, paperId, region, captionTranslation, onJumpToPage }) => {
    const holderRef = useRef<HTMLDivElement>(null);
    const [visible, setVisible] = useState(region.page <= 2);
    const [imgUrl, setImgUrl] = useState<string | null>(null);
    const [failed, setFailed] = useState(false);

    useEffect(() => {
      if (visible) return;
      const el = holderRef.current;
      if (!el || typeof IntersectionObserver === 'undefined') {
        setVisible(true);
        return;
      }
      const obs = new IntersectionObserver(
        (entries) => {
          if (entries.some((e) => e.isIntersecting)) {
            setVisible(true);
            obs.disconnect();
          }
        },
        { rootMargin: '420px 0px' }
      );
      obs.observe(el);
      return () => obs.disconnect();
    }, [visible]);

    useEffect(() => {
      if (!visible) return;
      let cancelled = false;
      renderPdfRegionCrop({
        pdfDoc,
        cacheNamespace: paperId,
        pageNum: region.page,
        bbox: region.bbox,
        targetWidth: 820,
      })
        .then((url) => {
          if (!cancelled) setImgUrl(url);
        })
        .catch(() => {
          if (!cancelled) setFailed(true);
        });
      return () => {
        cancelled = true;
      };
    }, [visible, pdfDoc, paperId, region.page, region.bbox]);

    const kindLabel =
      region.kind === 'table' ? '表' : region.kind === 'formula' ? '公式' : '图';
    const isFigure = region.kind === 'figure';
    const displayLabel = isFigure
      ? formatFigureDisplayLabel(region)
      : region.label || `${kindLabel} · p.${region.page}`;

    return (
      <figure ref={holderRef} className="bilingual-visual-card">
        <div className="bilingual-visual-head">
          <span className="bilingual-visual-label">{displayLabel}</span>
          <button
            type="button"
            className="bilingual-mini-btn"
            onClick={() => onJumpToPage(region.page, region.id)}
            title={`跳转到原 PDF 第 ${region.page} 页`}
          >
            <ArrowUpRight size={11} /> p.{region.page} 原页
          </button>
        </div>

        <div className="bilingual-visual-media">
          {imgUrl ? (
            <img
              src={imgUrl}
              alt={displayLabel}
              className="bilingual-visual-img"
            />
          ) : failed ? (
            <div className="bilingual-visual-placeholder">无法裁切预览，可点击右上角查看原页</div>
          ) : (
            <div className="bilingual-visual-placeholder">
              <Loader2 size={14} className="spin" /> 正在渲染{kindLabel}预览…
            </div>
          )}
        </div>

        {!isFigure && (region.caption || captionTranslation) && (
          <figcaption className="bilingual-visual-caption">
            {region.caption && (
              <div className="bilingual-caption-en">{region.caption}</div>
            )}
            {captionTranslation && (
              <div className="bilingual-caption-zh">{captionTranslation}</div>
            )}
          </figcaption>
        )}
      </figure>
    );
  }
);

type BilingualFlowItem =
  | {
      type: 'text';
      key: string;
      page: number;
      order: number;
      y: number;
      kind: 'heading' | 'paragraph' | 'caption';
      headingLevel?: 1 | 2 | 3;
      sourceText: string;
      translation?: string;
      block?: PaperOverlayBlock;
      logicalId: string;
      regionId?: string;
      status: 'done' | 'pending' | 'running' | 'failed';
      error?: string;
    }
  | {
      type: 'visual';
      key: string;
      page: number;
      order: number;
      y: number;
      region: PaperRegion;
      captionTranslation?: string;
    };

export interface BilingualReaderViewProps {
  paperId: string;
  paperTitle: string;
  paperTitleZh?: string;
  pdfDoc: pdfjsLib.PDFDocumentProxy | null;
  layout: PaperLayout | null;
  overlayBlocksByPage: Map<number, PaperOverlayBlock[]>;
  pendingUnits: BilingualPendingUnit[];
  currentPage: number;
  paperTheme: ResolvedPaperTheme;
  overlayFontFamily: OverlayFontFamily;
  overlayFontScale: number;
  isTranslating: boolean;
  onCurrentPageChange?: (page: number) => void;
  onJumpToPage: (page: number, regionId?: string) => void;
  onRetranslateBlock: (block: PaperOverlayBlock) => void;
  onRetryFailedUnit: (logicalId: string) => void;
  onAskAi: (quote: PaperChatQuote) => void;
  onInsertToNotes: (params: {
    page: number;
    text: string;
    translation?: string;
  }) => Promise<void>;
  onToast: (msg: string) => void;
}

export const BilingualReaderView: React.FC<BilingualReaderViewProps> = React.memo(
  ({
    paperId,
    paperTitle,
    paperTitleZh,
    pdfDoc,
    layout,
    overlayBlocksByPage,
    pendingUnits,
    paperTheme,
    overlayFontFamily,
    overlayFontScale,
    isTranslating,
    onCurrentPageChange,
    onJumpToPage,
    onRetranslateBlock,
    onRetryFailedUnit,
    onAskAi,
    onInsertToNotes,
    onToast,
  }) => {
    const scrollRef = useRef<HTMLDivElement>(null);
    const [copiedKey, setCopiedKey] = useState<string | null>(null);
    const [retranslatingId, setRetranslatingId] = useState<string | null>(null);

    const fontStack = useMemo(
      () => resolveOverlayFontStack(overlayFontFamily),
      [overlayFontFamily]
    );

    const baseZhFontSize = useMemo(
      () => Number((15 * Math.max(0.75, Math.min(1.3, overlayFontScale))).toFixed(1)),
      [overlayFontScale]
    );

    // Build unified reading-order flow across all pages, deduplicating stitched multi-slice
    // paragraphs and attaching translated captions to their visual figures/tables.
    const pageGroups = useMemo(() => {
      const totalPages = pdfDoc?.numPages || layout?.pageCount || 1;
      const seenLogicalGroups = new Set<string>();
      const seenBlockIds = new Set<string>();
      const captionTransByPageAndText = new Map<string, string>();

      const itemsByPage = new Map<number, BilingualFlowItem[]>();
      const pushItem = (page: number, item: BilingualFlowItem) => {
        const list = itemsByPage.get(page) || [];
        list.push(item);
        itemsByPage.set(page, list);
      };

      // 1. Collect all completed translated blocks
      for (let p = 1; p <= totalPages; p++) {
        const blocks = overlayBlocksByPage.get(p) || [];
        for (const blk of blocks) {
          seenBlockIds.add(blk.id);
          if (blk.logicalGroupId) {
            if (seenLogicalGroups.has(blk.logicalGroupId)) continue;
            seenLogicalGroups.add(blk.logicalGroupId);
          }
          const src = blk.fullLogicalSource || blk.sourceText;
          const zh = blk.fullLogicalTranslation || blk.translation;

          if (blk.kind === 'caption') {
            captionTransByPageAndText.set(`${p}:${src.slice(0, 48).toLowerCase()}`, zh);
          }

          pushItem(p, {
            type: 'text',
            key: blk.logicalGroupId || blk.id,
            page: p,
            order: blk.order ?? 0,
            y: blk.bbox.y,
            kind: blk.kind,
            headingLevel: blk.headingLevel,
            sourceText: src,
            translation: zh,
            block: blk,
            logicalId: blk.logicalGroupId || blk.id,
            regionId: blk.regionId,
            status: 'done',
          });
        }
      }

      // 2. Include pending/running/failed units that haven't completed yet
      for (const u of pendingUnits) {
        if (seenLogicalGroups.has(u.logicalId) || seenBlockIds.has(u.logicalId)) continue;
        seenLogicalGroups.add(u.logicalId);
        pushItem(u.page, {
          type: 'text',
          key: `pend-${u.logicalId}`,
          page: u.page,
          order: u.order,
          y: 0.5,
          kind: u.kind,
          headingLevel: u.headingLevel,
          sourceText: u.sourceText,
          logicalId: u.logicalId,
          regionId: u.regionId,
          status: u.status,
          error: u.error,
        });
      }

      // 3. Interleave Figures, Tables, and Display Formulas from PaddleOCR layout
      if (layout?.regions?.length) {
        for (const rg of layout.regions) {
          if (rg.kind !== 'figure' && rg.kind !== 'table' && rg.kind !== 'formula') {
            continue;
          }
          let captionZh: string | undefined;
          if (rg.caption) {
            const capKey = `${rg.captionPage || rg.page}:${rg.caption
              .slice(0, 48)
              .toLowerCase()}`;
            captionZh = captionTransByPageAndText.get(capKey);
          }
          pushItem(rg.page, {
            type: 'visual',
            key: `vis-${rg.id}`,
            page: rg.page,
            order: rg.order,
            y: rg.bbox.y,
            region: rg,
            captionTranslation: captionZh,
          });
        }
      }

      const out: Array<{ page: number; items: BilingualFlowItem[] }> = [];
      for (let p = 1; p <= totalPages; p++) {
        const items = itemsByPage.get(p) || [];
        if (items.length === 0) continue;
        items.sort((a, b) => a.order - b.order || a.y - b.y);
        out.push({ page: p, items });
      }
      return out;
    }, [pdfDoc, layout, overlayBlocksByPage, pendingUnits]);

    // Sync active page indicator as the user scrolls the bilingual stream
    const handleScroll = () => {
      const container = scrollRef.current;
      if (!container || !onCurrentPageChange) return;
      const markers = container.querySelectorAll<HTMLElement>('[data-bilingual-page]');
      const topY = container.getBoundingClientRect().top + 48;
      let active = 1;
      markers.forEach((el) => {
        if (el.getBoundingClientRect().top <= topY) {
          active = Number(el.dataset.bilingualPage || 1);
        }
      });
      onCurrentPageChange(active);
    };

    const handleCopy = async (key: string, en: string, zh?: string) => {
      const payload = zh ? `${en}\n\n${zh}` : en;
      try {
        await navigator.clipboard.writeText(payload);
        setCopiedKey(key);
        setTimeout(() => setCopiedKey((cur) => (cur === key ? null : cur)), 1500);
      } catch {
        onToast('复制失败，请手动选中复制');
      }
    };

    return (
      <div
        ref={scrollRef}
        className={`bilingual-reader-scroll paper-theme-${paperTheme}`}
        onScroll={handleScroll}
        style={
          {
            '--bilingual-font-family': fontStack,
            '--bilingual-zh-size': `${baseZhFontSize}px`,
          } as React.CSSProperties
        }
      >
        <article className="bilingual-article">
          <header className="bilingual-doc-header">
            <h1 className="bilingual-doc-title-en">{paperTitle}</h1>
            {paperTitleZh && (
              <div className="bilingual-doc-title-zh">{paperTitleZh}</div>
            )}
          </header>

          {pageGroups.length === 0 && (
            <div className="bilingual-empty-state">
              {isTranslating ? (
                <>
                  <Loader2 size={18} className="spin" />
                  <span>正在逐页生成双语对照流…</span>
                </>
              ) : (
                <span>暂无可展示的双语段落，请先完成版面解析或稍候片刻。</span>
              )}
            </div>
          )}

          {pageGroups.map((group) => (
            <section
              key={`bp-${group.page}`}
              className="bilingual-page-section"
              data-bilingual-page={group.page}
            >
              <div className="bilingual-page-divider">
                <span>第 {group.page} 页</span>
                <button
                  type="button"
                  className="bilingual-mini-btn"
                  onClick={() => onJumpToPage(group.page)}
                  title={`跳回第 ${group.page} 页原版面`}
                >
                  <ArrowUpRight size={11} /> 跳回原页
                </button>
              </div>

              {group.items.map((item) => {
                if (item.type === 'visual') {
                  if (!pdfDoc) return null;
                  return (
                    <BilingualVisualCard
                      key={item.key}
                      pdfDoc={pdfDoc}
                      paperId={paperId}
                      region={item.region}
                      captionTranslation={item.captionTranslation}
                      onJumpToPage={onJumpToPage}
                    />
                  );
                }

                if (item.kind === 'heading') {
                  return (
                    <div
                      key={item.key}
                      className={`bilingual-heading-block level-${item.headingLevel || 2}`}
                    >
                      <div className="bilingual-heading-zh">
                        {item.translation || item.sourceText}
                      </div>
                      {item.translation && (
                        <div className="bilingual-heading-en">{item.sourceText}</div>
                      )}
                    </div>
                  );
                }

                const isRetranslating =
                  retranslatingId === item.logicalId || item.status === 'running';

                return (
                  <div
                    key={item.key}
                    className={`bilingual-pair-card kind-${item.kind}`}
                  >
                    <div className="bilingual-pair-en">{item.sourceText}</div>

                    {item.status === 'done' && item.translation ? (
                      <div className="bilingual-pair-zh">{item.translation}</div>
                    ) : item.status === 'failed' ? (
                      <div className="bilingual-pair-failed">
                        <AlertCircle size={13} />
                        <span>{item.error || '本段翻译暂未成功'}</span>
                        <button
                          type="button"
                          className="btn btn-sm btn-ghost"
                          onClick={() => onRetryFailedUnit(item.logicalId)}
                        >
                          <RotateCw size={11} /> 重译此段
                        </button>
                      </div>
                    ) : (
                      <div className="bilingual-pair-pending">
                        <Loader2 size={12} className="spin" />
                        <span>正在翻译此段…</span>
                      </div>
                    )}

                    <div className="bilingual-pair-actions">
                      <button
                        type="button"
                        className="bilingual-mini-btn"
                        onClick={() =>
                          void handleCopy(item.key, item.sourceText, item.translation)
                        }
                        title="复制双语段落"
                      >
                        {copiedKey === item.key ? (
                          <>
                            <Check size={11} /> 已复制
                          </>
                        ) : (
                          <>
                            <Copy size={11} /> 复制
                          </>
                        )}
                      </button>

                      {item.block && (
                        <button
                          type="button"
                          className="bilingual-mini-btn"
                          disabled={isRetranslating}
                          onClick={async () => {
                            if (!item.block) return;
                            setRetranslatingId(item.logicalId);
                            try {
                              await onRetranslateBlock(item.block);
                            } finally {
                              setRetranslatingId((cur) =>
                                cur === item.logicalId ? null : cur
                              );
                            }
                          }}
                          title="使用当前模型重新翻译本段"
                        >
                          <RotateCw
                            size={11}
                            className={isRetranslating ? 'spin' : ''}
                          />{' '}
                          重译
                        </button>
                      )}

                      <button
                        type="button"
                        className="bilingual-mini-btn"
                        onClick={() =>
                          onAskAi({
                            page: item.page,
                            text: item.sourceText,
                            regionId: item.regionId,
                          })
                        }
                        title="发送到 AI 对话深入提问"
                      >
                        <Sparkles size={11} /> 问 AI
                      </button>

                      <button
                        type="button"
                        className="bilingual-mini-btn"
                        onClick={() =>
                          void onInsertToNotes({
                            page: item.page,
                            text: item.sourceText,
                            translation: item.translation,
                          })
                        }
                        title="插入双语摘录到 NOTES.md"
                      >
                        <FilePlus2 size={11} /> 记笔记
                      </button>

                      <button
                        type="button"
                        className="bilingual-mini-btn"
                        onClick={() => onJumpToPage(item.page, item.regionId)}
                        title={`定位到原 PDF 第 ${item.page} 页`}
                      >
                        <ArrowUpRight size={11} /> p.{item.page}
                      </button>
                    </div>
                  </div>
                );
              })}
            </section>
          ))}
        </article>
      </div>
    );
  }
);
