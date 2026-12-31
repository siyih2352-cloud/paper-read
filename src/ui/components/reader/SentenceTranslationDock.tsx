import React from 'react';
import {
  FilePlus2,
  Languages,
  Loader2,
  Maximize2,
  Pin,
  PinOff,
  Plus,
  RotateCw,
  Sparkles,
  Undo2,
  X,
} from 'lucide-react';
import type {
  HighlightColor,
  MarkRect,
  PaperChatQuote,
  PaperMark,
  PaperRegion,
  TranslateResult,
} from '../../../shared/types';
import type { SentenceNavigationGroup } from '../../lib/sentence';

export const COLOR_LABEL: Record<HighlightColor, string> = {
  yellow: '黄色',
  green: '绿色',
  blue: '蓝色',
  pink: '粉色',
};

export interface DockSegment {
  text: string;
  page: number;
  rects: MarkRect[];
}

export interface DockedReadingState {
  text: string;
  page: number;
  rects: MarkRect[];
  region?: PaperRegion;
  isSentence: boolean;
  isWord?: boolean;
  context?: string;
  segments?: DockSegment[];
  stitchedLabel?: string;
  sentenceGroup?: SentenceNavigationGroup;
  sentenceIndex?: number;
  translating: boolean;
  result?: TranslateResult;
  error?: string;
}

interface SentenceTranslationDockProps {
  dockRef: React.RefObject<HTMLDivElement | null>;
  dockState: DockedReadingState;
  dockHeight: number | null;
  onResetDockHeight: () => void;
  resizingDock: boolean;
  onStartResizeDock: (e: React.PointerEvent<HTMLDivElement>) => void;
  appendMode: boolean;
  onToggleAppendMode: () => void;
  onUndoAppend: () => void;
  onSelectFullParagraph: (region: PaperRegion) => void;
  activeMark: PaperMark | null;
  onToggleHighlightColor: (color: HighlightColor) => void;
  onForceRetranslate: () => void;
  onInsertToNotes: () => void;
  onSendQuoteToChat: (quote: PaperChatQuote) => void;
  dockPinned: boolean;
  onToggleDockPinned: () => void;
  onDismiss: () => void;
  translationFontSize: number;
}

export const SentenceTranslationDock: React.FC<SentenceTranslationDockProps> = ({
  dockRef,
  dockState,
  dockHeight,
  onResetDockHeight,
  resizingDock,
  onStartResizeDock,
  appendMode,
  onToggleAppendMode,
  onUndoAppend,
  onSelectFullParagraph,
  activeMark,
  onToggleHighlightColor,
  onForceRetranslate,
  onInsertToNotes,
  onSendQuoteToChat,
  dockPinned,
  onToggleDockPinned,
  onDismiss,
  translationFontSize,
}) => {
  return (
    <div
      ref={dockRef}
      className="sentence-dock sentence-dock-minimal"
      style={dockHeight ? { height: dockHeight } : undefined}
    >
      <div
        className={`sentence-dock-resizer${resizingDock ? ' dragging' : ''}`}
        onPointerDown={onStartResizeDock}
        onDoubleClick={onResetDockHeight}
        title="上下拖拽调整翻译区高度（双击恢复默认）"
      >
        <span className="sentence-dock-grip" />
      </div>

      <div className="sentence-dock-header">
        <div className="dock-toolbar-group">
          <span className="dock-page-chip">
            <Languages size={12} style={{ color: 'var(--accent)' }} />
            p.{dockState.page}
          </span>

          <button
            type="button"
            className={`dock-action-btn${appendMode ? ' is-active' : ''}`}
            onClick={onToggleAppendMode}
            title={
              appendMode
                ? '拼接模式已开启：继续点击下一句将合并翻译（再点关闭）'
                : '开启拼接模式（或按住 Shift 点击下一句追加合并翻译）'
            }
          >
            <Plus size={12} /> 拼接
          </button>

          {dockState.segments && dockState.segments.length > 1 && (
            <button
              type="button"
              className="dock-action-btn"
              onClick={onUndoAppend}
              title="撤销上一次追加拼接的片段"
            >
              <Undo2 size={12} /> 撤销
            </button>
          )}

          {dockState.isSentence && dockState.region && (
            <button
              type="button"
              className="dock-action-btn"
              onClick={() => onSelectFullParagraph(dockState.region!)}
              title="扩展翻译当前完整逻辑段落（含跨栏/跨页续接）"
            >
              <Maximize2 size={12} /> 整段
            </button>
          )}
        </div>

        <div className="dock-toolbar-group">
          <div
            className="dock-color-group"
            title={
              activeMark
                ? `当前${COLOR_LABEL[activeMark.color]}高亮：点击其他颜色换色，再点同色取消`
                : '选择荧光笔颜色高亮当前内容'
            }
          >
            {(['yellow', 'green', 'blue', 'pink'] as HighlightColor[]).map((c) => {
              const isActive = activeMark?.color === c;
              return (
                <button
                  key={c}
                  type="button"
                  className={`color-dot ${c}${isActive ? ' active' : ''}`}
                  title={
                    isActive
                      ? `取消${COLOR_LABEL[c]}高亮`
                      : activeMark
                        ? `切换为${COLOR_LABEL[c]}高亮`
                        : `用${COLOR_LABEL[c]}荧光笔高亮`
                  }
                  onClick={() => onToggleHighlightColor(c)}
                />
              );
            })}
          </div>

          <button
            type="button"
            className="dock-action-btn is-icon"
            disabled={dockState.translating}
            onClick={onForceRetranslate}
            title="重新翻译"
          >
            <RotateCw size={12} className={dockState.translating ? 'spin' : ''} />
          </button>

          <button
            type="button"
            className="dock-action-btn"
            onClick={onInsertToNotes}
            title="附带页码引用与译文插入 NOTES.md"
          >
            <FilePlus2 size={12} /> 记笔记
          </button>

          <button
            type="button"
            className="dock-action-btn"
            onClick={() =>
              onSendQuoteToChat({
                page: dockState.page,
                text: dockState.text,
                regionId: dockState.region?.id,
                regionLabel: dockState.region?.label,
                isWord: dockState.isWord,
              })
            }
            title="带入右侧双栏 AI 对话继续提问"
          >
            <Sparkles size={12} /> 问 AI
          </button>

          <button
            type="button"
            className={`dock-action-btn${dockPinned ? ' is-active' : ''}`}
            onClick={onToggleDockPinned}
            title={
              dockPinned
                ? '已常驻底部（点击取消常驻，此后点空白处自动收起）'
                : '固定常驻在底部（默认点击空白处自动收起）'
            }
          >
            {dockPinned ? <Pin size={12} /> : <PinOff size={12} />}
            常驻
          </button>

          <button
            type="button"
            className="dock-action-btn is-icon"
            onClick={onDismiss}
            title="关闭翻译栏 (Esc)"
          >
            <X size={13} />
          </button>
        </div>
      </div>

      <div className="sentence-dock-body sentence-dock-body-minimal">
        {dockState.translating ? (
          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              gap: 6,
              color: 'var(--text-2)',
              fontSize: Math.max(12, translationFontSize - 1),
            }}
          >
            <Loader2 size={13} className="spin" /> 正在翻译...
          </div>
        ) : dockState.error ? (
          <div style={{ color: 'var(--danger)', fontSize: 12 }}>{dockState.error}</div>
        ) : (
          <div
            className="sentence-dock-translation"
            style={{ fontSize: translationFontSize }}
          >
            {dockState.result?.translation}
          </div>
        )}
      </div>
    </div>
  );
};
