import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type {
  InstallableFontId,
  InstallableFontInfo,
} from '../shared/types.js';
import { writeFileAtomicSync } from './fs-atomic.js';
import { applyGithubProxy } from './updater.js';

const inFlightFontInstalls = new Map<
  string,
  Promise<{
    installedPath: string;
    font: InstallableFontInfo;
    fonts: InstallableFontInfo[];
  }>
>();

interface FontCatalogEntry {
  id: InstallableFontId;
  labelZh: string;
  subtitleZh: string;
  familyCss: string;
  filename: string;
  altFilenames?: string[];
  sizeHint: string;
  downloadUrl: string;
}

const FONT_CATALOG: FontCatalogEntry[] = [
  {
    id: 'lxgw',
    labelZh: '霞鹜文楷',
    subtitleZh: '温和书卷楷体 · 久读护眼（OFL）',
    familyCss:
      "'LXGW WenKai Lite', 'LXGW WenKai', 'Kaiti SC', 'STKaiti', 'KaiTi', serif",
    filename: 'LXGWWenKaiLite-Regular.ttf',
    altFilenames: ['LXGWWenKai-Regular.ttf', 'LXGWWenKaiLite-Regular.ttf'],
    sizeHint: '~4.5 MB',
    downloadUrl:
      'https://github.com/lxgw/LxgwWenKai-Lite/releases/latest/download/LXGWWenKaiLite-Regular.ttf',
  },
  {
    id: 'source-serif',
    labelZh: '思源宋体',
    subtitleZh: '中文学术期刊标准衬线（OFL）',
    familyCss:
      "'Source Han Serif SC', 'Noto Serif CJK SC', 'Songti SC', 'STSong', 'SimSun', serif",
    filename: 'SourceHanSerifSC-Regular.otf',
    altFilenames: ['SourceHanSerifSC-Regular.otf', 'NotoSerifCJKsc-Regular.otf'],
    sizeHint: '~15 MB',
    downloadUrl:
      'https://github.com/adobe-fonts/source-han-serif/raw/release/OTF/SimplifiedChinese/SourceHanSerifSC-Regular.otf',
  },
  {
    id: 'source-sans',
    labelZh: '思源黑体',
    subtitleZh: '跨平台锐利无衬线（OFL）',
    familyCss:
      "'Source Han Sans SC', 'Noto Sans CJK SC', 'PingFang SC', 'Microsoft YaHei', sans-serif",
    filename: 'SourceHanSansSC-Regular.otf',
    altFilenames: ['SourceHanSansSC-Regular.otf', 'NotoSansCJKsc-Regular.otf'],
    sizeHint: '~16 MB',
    downloadUrl:
      'https://github.com/adobe-fonts/source-han-sans/raw/release/OTF/SimplifiedChinese/SourceHanSansSC-Regular.otf',
  },
];

export function resolveUserFontDir(platform = process.platform): string {
  if (platform === 'darwin') {
    return path.join(os.homedir(), 'Library', 'Fonts');
  }
  if (platform === 'win32') {
    const localAppData =
      process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local');
    return path.join(localAppData, 'Microsoft', 'Windows', 'Fonts');
  }
  return path.join(os.homedir(), '.local', 'share', 'fonts');
}

function getFontSearchDirs(customUserDir?: string): string[] {
  const userDir = customUserDir || resolveUserFontDir();
  const dirs = [userDir];
  if (!customUserDir) {
    if (process.platform === 'darwin') {
      dirs.push('/Library/Fonts', '/System/Library/Fonts');
    } else if (process.platform === 'linux') {
      dirs.push('/usr/local/share/fonts', '/usr/share/fonts');
    }
  }
  return dirs;
}

function findInstalledFontPath(
  entry: FontCatalogEntry,
  searchDirs: string[]
): string | undefined {
  const names = [entry.filename, ...(entry.altFilenames || [])];
  for (const dir of searchDirs) {
    if (!fs.existsSync(dir)) continue;
    for (const name of names) {
      const full = path.join(dir, name);
      try {
        const st = fs.statSync(full);
        if (st.isFile() && st.size > 16_000) return full;
      } catch {
        // continue
      }
    }
  }
  return undefined;
}

/**
 * Validate TrueType / OpenType / TTC magic bytes so HTML error pages or proxy
 * blocks can never be silently written into the user's OS Fonts folder.
 */
export function isValidFontBinary(buf: Buffer): boolean {
  if (!buf || buf.byteLength < 64) return false;
  const tag = buf.subarray(0, 4).toString('ascii');
  // OpenType ('OTTO'), TrueType collection ('ttcf'), Apple TrueType ('true')
  if (tag === 'OTTO' || tag === 'ttcf' || tag === 'true') return true;
  // Standard TrueType SFNT: 00 01 00 00
  if (buf[0] === 0x00 && buf[1] === 0x01 && buf[2] === 0x00 && buf[3] === 0x00) {
    return true;
  }
  return false;
}

export function listInstallableFonts(opts?: {
  userFontDir?: string;
}): InstallableFontInfo[] {
  const searchDirs = getFontSearchDirs(opts?.userFontDir);
  return FONT_CATALOG.map((entry) => {
    const installedPath = findInstalledFontPath(entry, searchDirs);
    return {
      id: entry.id,
      labelZh: entry.labelZh,
      subtitleZh: entry.subtitleZh,
      familyCss: entry.familyCss,
      filename: entry.filename,
      sizeHint: entry.sizeHint,
      installed: Boolean(installedPath),
      ...(installedPath ? { installPath: installedPath } : {}),
    };
  });
}

export async function installAcademicFont(params: {
  fontId: InstallableFontId;
  githubProxy?: string;
  userFontDir?: string;
  fetchImpl?: typeof fetch;
}): Promise<{
  installedPath: string;
  font: InstallableFontInfo;
  fonts: InstallableFontInfo[];
}> {
  const entry = FONT_CATALOG.find((f) => f.id === params.fontId);
  if (!entry) {
    throw new Error(`Unsupported font id: ${params.fontId}`);
  }

  const targetDir = params.userFontDir || resolveUserFontDir();
  const lockKey = `${path.resolve(targetDir)}::${entry.id}`;
  const pending = inFlightFontInstalls.get(lockKey);
  if (pending) return pending;

  const task = (async () => {
    fs.mkdirSync(targetDir, { recursive: true });
    const targetPath = path.join(targetDir, entry.filename);

    const already = findInstalledFontPath(entry, getFontSearchDirs(params.userFontDir));
    if (already) {
      const fonts = listInstallableFonts({ userFontDir: params.userFontDir });
      const font = fonts.find((f) => f.id === entry.id)!;
      return { installedPath: already, font, fonts };
    }

    const url = applyGithubProxy(entry.downloadUrl, params.githubProxy);
    const fetcher = params.fetchImpl || fetch;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 90_000);
    let buf: Buffer;
    try {
      const res = await fetcher(url, {
        headers: { 'User-Agent': 'PaperRead-FontInstaller/1.20' },
        redirect: 'follow',
        signal: controller.signal,
      });
      if (!res.ok) {
        throw new Error(
          `字体下载失败 (HTTP ${res.status})，可在「设置 → 常规」配置 GitHub 代理后重试`
        );
      }
      buf = Buffer.from(await res.arrayBuffer());
    } finally {
      clearTimeout(timer);
    }

    if (!isValidFontBinary(buf)) {
      throw new Error(
        '下载到的文件不是有效的 TTF/OTF 字体（可能被网络代理拦截），请检查代理设置后重试。'
      );
    }

    writeFileAtomicSync(targetPath, buf);

    // Register per-user font in Windows registry so Chromium/WebView recognizes it without reboot
    if (process.platform === 'win32' && !params.userFontDir) {
      try {
        const formatTag = entry.filename.toLowerCase().endsWith('.otf')
          ? 'OpenType'
          : 'TrueType';
        const regName = `${entry.labelZh} (${formatTag})`;
        execFileSync(
          'reg',
          [
            'add',
            'HKCU\\Software\\Microsoft\\Windows NT\\CurrentVersion\\Fonts',
            '/v',
            regName,
            '/t',
            'REG_SZ',
            '/d',
            targetPath,
            '/f',
          ],
          { stdio: 'ignore', timeout: 6000, windowsHide: true }
        );
      } catch {
        // non-fatal on restricted Windows accounts
      }
    }

    // Refresh Linux fontconfig cache quietly if present
    if (process.platform === 'linux' && !params.userFontDir) {
      try {
        execFileSync('fc-cache', ['-f', targetDir], { stdio: 'ignore', timeout: 8000 });
      } catch {
        // non-fatal
      }
    }

    const fonts = listInstallableFonts({ userFontDir: params.userFontDir });
    const font = fonts.find((f) => f.id === entry.id)!;
    return { installedPath: targetPath, font, fonts };
  })().finally(() => {
    inFlightFontInstalls.delete(lockKey);
  });

  inFlightFontInstalls.set(lockKey, task);
  return task;
}
