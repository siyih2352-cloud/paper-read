import { useCallback, useEffect, useState } from 'react';
import type { InstallableFontId, InstallableFontInfo } from '../../shared/types';
import type { PaperReadHostBridge } from './mcp';

export function useAcademicFonts(bridge: PaperReadHostBridge, enabled: boolean) {
  const [installableFonts, setInstallableFonts] = useState<InstallableFontInfo[]>([]);
  const [installingFontId, setInstallingFontId] = useState<InstallableFontId | null>(null);

  const refreshFonts = useCallback(async () => {
    try {
      const res = await bridge.callTool<{ fonts: InstallableFontInfo[] }>(
        'app_list_fonts',
        {}
      );
      if (Array.isArray(res?.fonts)) {
        setInstallableFonts(res.fonts);
      }
    } catch {
      // ignore offline/sandbox list failure
    }
  }, [bridge]);

  useEffect(() => {
    if (!enabled) return;
    void refreshFonts();
  }, [enabled, refreshFonts]);

  const installFont = useCallback(
    async (
      fontId: InstallableFontId
    ): Promise<{
      installedPath: string;
      font: InstallableFontInfo;
      fonts: InstallableFontInfo[];
    } | null> => {
      if (installingFontId) return null;
      setInstallingFontId(fontId);
      try {
        const res = await bridge.callTool<{
          installedPath: string;
          font: InstallableFontInfo;
          fonts: InstallableFontInfo[];
        }>('app_install_font', { font_id: fontId });
        if (Array.isArray(res?.fonts)) {
          setInstallableFonts(res.fonts);
        }
        return res;
      } finally {
        setInstallingFontId(null);
      }
    },
    [bridge, installingFontId]
  );

  return {
    installableFonts,
    installingFontId,
    refreshFonts,
    installFont,
  };
}
