import React from 'react';
import { Check, Download, Loader2 } from 'lucide-react';
import type {
  InstallableFontId,
  InstallableFontInfo,
  OverlayFontFamily,
  PdfPaperTheme,
} from '../../../shared/types';

export const PDF_PAPER_THEME_OPTIONS: Array<{
  id: PdfPaperTheme;
  label: string;
  swatch: string;
  hint: string;
}> = [
  {
    id: 'auto',
    label: '跟随',
    swatch: 'linear-gradient(135deg,#fff 50%,#1c1f26 50%)',
    hint: '自动同步当前明暗主题',
  },
  { id: 'white', label: '纯白', swatch: '#ffffff', hint: '原版白纸高对比' },
  { id: 'beige', label: '羊皮米', swatch: '#f5efe0', hint: '柔和暖米纸张护眼' },
  { id: 'green', label: '护眼绿', swatch: '#e6f2e8', hint: '清新淡绿久读不累' },
  {
    id: 'dark',
    label: '暗夜',
    swatch: '#1c1f26',
    hint: '深灰底柔白字，插图自动保真',
  },
];

export const SYSTEM_OVERLAY_FONTS: Array<{
  id: OverlayFontFamily;
  label: string;
  sampleFont: string;
}> = [
  {
    id: 'serif',
    label: '学术衬线',
    sampleFont: "ui-serif, 'Times New Roman', 'Songti SC', 'SimSun', serif",
  },
  {
    id: 'sans',
    label: '系统黑体',
    sampleFont: "'PingFang SC', 'Microsoft YaHei', sans-serif",
  },
  { id: 'kaiti', label: '书卷楷体', sampleFont: "'Kaiti SC', 'KaiTi', serif" },
  {
    id: 'fangsong',
    label: '公文仿宋',
    sampleFont: "'STFangsong', 'FangSong', serif",
  },
];

export function detectHostDarkMode(): boolean {
  const dt = document.documentElement.getAttribute('data-theme');
  if (dt === 'dark') return true;
  if (dt === 'light') return false;
  return Boolean(window.matchMedia?.('(prefers-color-scheme: dark)')?.matches);
}

interface ReaderTypographyPopoverProps {
  open: boolean;
  onToggleOpen: () => void;
  menuRef: React.RefObject<HTMLDivElement | null>;
  pdfPaperTheme: PdfPaperTheme;
  onPdfPaperThemeChange?: (nextTheme: PdfPaperTheme) => void;
  showDockFontStepper: boolean;
  translationFontSize: number;
  onTranslationFontSizeChange?: (nextSize: number) => void;
  overlayFontScale: number;
  onOverlayFontScaleChange?: (nextScale: number) => void;
  overlayPreserveCitations: boolean;
  onOverlayPreserveCitationsChange?: (nextVal: boolean) => void;
  overlayFontFamily: OverlayFontFamily;
  onOverlayFontFamilyChange?: (nextFamily: OverlayFontFamily) => void;
  installableFonts: InstallableFontInfo[];
  installingFontId: InstallableFontId | null;
  onInstallAcademicFont: (fontId: InstallableFontId) => void;
}

export const ReaderTypographyPopover: React.FC<ReaderTypographyPopoverProps> = ({
  open,
  onToggleOpen,
  menuRef,
  pdfPaperTheme,
  onPdfPaperThemeChange,
  showDockFontStepper,
  translationFontSize,
  onTranslationFontSizeChange,
  overlayFontScale,
  onOverlayFontScaleChange,
  overlayPreserveCitations,
  onOverlayPreserveCitationsChange,
  overlayFontFamily,
  onOverlayFontFamilyChange,
  installableFonts,
  installingFontId,
  onInstallAcademicFont,
}) => {
  return (
    <div ref={menuRef} className="paper-theme-switcher">
      <button
        type="button"
        className={`btn btn-sm ${open ? 'btn-primary' : 'btn-ghost'}`}
        onClick={onToggleOpen}
        title="阅读排版与纸面背景（背景色 / 底部精读与全文译字号 / 安装开源学术字体）"
      >
        <span style={{ fontWeight: 700, fontSize: 12, letterSpacing: '-0.02em' }}>
          Aa
        </span>
        <span
          className="paper-theme-swatch-dot"
          style={{
            background:
              PDF_PAPER_THEME_OPTIONS.find((o) => o.id === pdfPaperTheme)?.swatch ||
              '#ffffff',
          }}
        />
      </button>
      {open && (
        <div className="paper-theme-popover typography-popover">
          <div className="paper-theme-popover-title">阅读背景</div>
          <div className="paper-theme-swatch-row">
            {PDF_PAPER_THEME_OPTIONS.map((opt) => (
              <button
                key={opt.id}
                type="button"
                className={`paper-theme-swatch-pill${
                  pdfPaperTheme === opt.id ? ' active' : ''
                }`}
                title={opt.hint}
                onClick={() => onPdfPaperThemeChange?.(opt.id)}
              >
                <span
                  className="paper-theme-option-swatch"
                  style={{ background: opt.swatch }}
                />
                <span>{opt.label}</span>
              </button>
            ))}
          </div>

          <div className="typography-popover-divider" />

          {showDockFontStepper && (
            <div className="typography-size-row">
              <span className="paper-theme-popover-title" style={{ padding: 0 }}>
                底部精读字号
              </span>
              <div className="font-size-stepper">
                <button
                  type="button"
                  className="btn btn-ghost btn-sm"
                  disabled={translationFontSize <= 12}
                  onClick={() =>
                    onTranslationFontSizeChange?.(
                      Math.max(12, translationFontSize - 1)
                    )
                  }
                  title="缩小底部精读译文字号"
                >
                  A-
                </button>
                <span className="font-size-stepper-val">
                  {translationFontSize}px
                </span>
                <button
                  type="button"
                  className="btn btn-ghost btn-sm"
                  disabled={translationFontSize >= 22}
                  onClick={() =>
                    onTranslationFontSizeChange?.(
                      Math.min(22, translationFontSize + 1)
                    )
                  }
                  title="放大底部精读译文字号"
                >
                  A+
                </button>
                {translationFontSize !== 14 && (
                  <button
                    type="button"
                    className="btn btn-ghost btn-sm"
                    style={{ fontSize: 10.5 }}
                    onClick={() => onTranslationFontSizeChange?.(14)}
                  >
                    重置
                  </button>
                )}
              </div>
            </div>
          )}

          <div className="typography-size-row">
            <span className="paper-theme-popover-title" style={{ padding: 0 }}>
              全文译字号
            </span>
            <div className="font-size-stepper">
              <button
                type="button"
                className="btn btn-ghost btn-sm"
                disabled={overlayFontScale <= 0.75}
                onClick={() =>
                  onOverlayFontScaleChange?.(
                    Number(Math.max(0.75, overlayFontScale - 0.05).toFixed(2))
                  )
                }
                title="缩小译文字号"
              >
                A-
              </button>
              <span className="font-size-stepper-val">
                {Math.round(overlayFontScale * 100)}%
              </span>
              <button
                type="button"
                className="btn btn-ghost btn-sm"
                disabled={overlayFontScale >= 1.3}
                onClick={() =>
                  onOverlayFontScaleChange?.(
                    Number(Math.min(1.3, overlayFontScale + 0.05).toFixed(2))
                  )
                }
                title="放大译文字号"
              >
                A+
              </button>
              {Math.abs(overlayFontScale - 1.0) > 0.005 && (
                <button
                  type="button"
                  className="btn btn-ghost btn-sm"
                  style={{ fontSize: 10.5 }}
                  onClick={() => onOverlayFontScaleChange?.(1.0)}
                >
                  重置
                </button>
              )}
            </div>
          </div>

          <label
            className="typography-toggle-row"
            title="默认隐藏正文中的 [1] 或上标数字引用；开启后将在译文中完整保留并保护引用编号"
          >
            <span>译文保留引用编号 [1]</span>
            <input
              type="checkbox"
              checked={overlayPreserveCitations}
              onChange={(e) => onOverlayPreserveCitationsChange?.(e.target.checked)}
            />
          </label>

          <div className="typography-popover-divider" />

          <div className="paper-theme-popover-title">全文译字体（系统内置）</div>
          <div className="typography-font-grid">
            {SYSTEM_OVERLAY_FONTS.map((f) => (
              <button
                key={f.id}
                type="button"
                className={`typography-font-chip${
                  overlayFontFamily === f.id ? ' active' : ''
                }`}
                style={{ fontFamily: f.sampleFont }}
                onClick={() => onOverlayFontFamilyChange?.(f.id)}
              >
                {f.label}
              </button>
            ))}
          </div>

          {installableFonts.length > 0 && (
            <>
              <div
                className="paper-theme-popover-title"
                style={{ marginTop: 6 }}
              >
                精选开源学术字体（一键安装至系统）
              </div>
              <div className="typography-install-list">
                {installableFonts.map((f) => {
                  const isSelected = overlayFontFamily === f.id;
                  const isInstalling = installingFontId === f.id;
                  return (
                    <div
                      key={f.id}
                      className={`typography-install-row${
                        isSelected ? ' active' : ''
                      }`}
                    >
                      <button
                        type="button"
                        className="typography-install-select"
                        style={{ fontFamily: f.familyCss }}
                        onClick={() => onOverlayFontFamilyChange?.(f.id)}
                        title={f.subtitleZh}
                      >
                        <span className="typography-install-name">
                          {f.labelZh}
                          {f.installed && (
                            <Check
                              size={11}
                              style={{ color: 'var(--success)' }}
                            />
                          )}
                        </span>
                        <span className="typography-install-sub">
                          {f.installed ? '已安装本机' : f.sizeHint}
                        </span>
                      </button>
                      {!f.installed && (
                        <button
                          type="button"
                          className="btn btn-sm btn-ghost"
                          disabled={Boolean(installingFontId)}
                          onClick={() => onInstallAcademicFont(f.id)}
                          title={`下载并安装 ${f.labelZh} 到本机字体目录`}
                        >
                          {isInstalling ? (
                            <Loader2 size={11} className="spin" />
                          ) : (
                            <Download size={11} />
                          )}
                          {isInstalling ? '安装中' : '安装'}
                        </button>
                      )}
                    </div>
                  );
                })}
              </div>
            </>
          )}
        </div>
      )}
    </div>
  );
};
