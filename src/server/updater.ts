import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { UpdateStatus } from '../shared/types.js';
import type { ConfigStore } from './config.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

export const GITHUB_REPO = 'siyih2352-cloud/paper-read';
export const GITHUB_WEB_LATEST_RELEASE = `https://github.com/${GITHUB_REPO}/releases/latest`;
export const GITHUB_LATEST_RELEASE_API = `https://api.github.com/repos/${GITHUB_REPO}/releases/latest`;
export const BUNDLE_ASSET_NAME = 'paper-read-bundle.tar.gz';
export const CHECKSUM_ASSET_NAME = 'SHA256SUMS.txt';
export const AUTO_CHECK_INTERVAL_MS = 6 * 60 * 60 * 1000; // 6 hours

export function extractTagFromReleaseUrl(url: string): string | null {
  const m = url.match(/\/releases\/tag\/([^/?#]+)/i);
  return m ? decodeURIComponent(m[1]).trim() : null;
}

export function buildReleaseUrls(tag: string) {
  const cleanTag = tag.startsWith('v') ? tag : `v${tag}`;
  return {
    releaseUrl: `https://github.com/${GITHUB_REPO}/releases/tag/${encodeURIComponent(cleanTag)}`,
    bundleUrl: `https://github.com/${GITHUB_REPO}/releases/download/${encodeURIComponent(cleanTag)}/${BUNDLE_ASSET_NAME}`,
    checksumUrl: `https://github.com/${GITHUB_REPO}/releases/download/${encodeURIComponent(cleanTag)}/${CHECKSUM_ASSET_NAME}`,
  };
}

export function normalizeSemver(raw: string): string {
  return raw.trim().replace(/^v/i, '').split('-')[0].trim();
}

export function compareSemver(a: string, b: string): -1 | 0 | 1 {
  const pa = normalizeSemver(a)
    .split('.')
    .map((n) => Number.parseInt(n, 10) || 0);
  const pb = normalizeSemver(b)
    .split('.')
    .map((n) => Number.parseInt(n, 10) || 0);
  for (let i = 0; i < 3; i++) {
    const va = pa[i] || 0;
    const vb = pb[i] || 0;
    if (va > vb) return 1;
    if (va < vb) return -1;
  }
  return 0;
}

export function parseSha256Sums(
  text: string,
  targetFilename = BUNDLE_ASSET_NAME
): string | null {
  for (const line of text.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    const m = trimmed.match(/^([a-fA-F0-9]{64})\s+\*?(.+)$/);
    if (!m) continue;
    const fname = path.posix.basename(m[2].trim());
    if (fname === targetFilename) {
      return m[1].toLowerCase();
    }
  }
  return null;
}

export function applyGithubProxy(url: string, proxyPrefix?: string): string {
  const proxy = (proxyPrefix || '').trim();
  if (!proxy) return url;
  if (!/^https?:\/\//i.test(proxy)) return url;
  if (!/^https:\/\/github\.com\//i.test(url)) return url;
  const cleanProxy = proxy.replace(/\/+$/, '');
  return `${cleanProxy}/${url}`;
}

function copyRecursive(src: string, dst: string): void {
  const st = fs.lstatSync(src);
  if (st.isSymbolicLink()) {
    const linkTarget = fs.readlinkSync(src);
    fs.mkdirSync(path.dirname(dst), { recursive: true });
    fs.symlinkSync(linkTarget, dst);
    return;
  }
  if (st.isDirectory()) {
    fs.mkdirSync(dst, { recursive: true });
    for (const entry of fs.readdirSync(src)) {
      copyRecursive(path.join(src, entry), path.join(dst, entry));
    }
  } else {
    fs.mkdirSync(path.dirname(dst), { recursive: true });
    fs.copyFileSync(src, dst);
  }
}

function removePathSafe(target: string): void {
  try {
    const st = fs.lstatSync(target);
    if (st.isSymbolicLink() || st.isFile()) {
      fs.unlinkSync(target);
    } else {
      fs.rmSync(target, { recursive: true, force: true });
    }
  } catch {
    // does not exist
  }
}

async function fetchWithTimeout(
  url: string,
  init: RequestInit = {},
  timeoutMs = 15_000
): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, { ...init, signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

interface GitHubReleaseAsset {
  name: string;
  browser_download_url: string;
  size?: number;
}

interface GitHubReleasePayload {
  tag_name?: string;
  html_url?: string;
  body?: string;
  draft?: boolean;
  prerelease?: boolean;
  published_at?: string;
  assets?: GitHubReleaseAsset[];
}

const MANAGED_PLUGIN_ENTRIES = [
  'plugin.json',
  'mcp_config.json',
  'package.json',
  'README.md',
  'assets',
  'bin',
  'skills',
  'dist',
  'node_modules',
];

export class PluginUpdater {
  private readonly configStore: ConfigStore;
  private readonly pluginRoot: string;
  private readonly currentVersion: string;
  private readonly canSelfUpdate: boolean;
  private status: UpdateStatus;
  private initialTimer: ReturnType<typeof setTimeout> | null = null;
  private periodicTimer: ReturnType<typeof setInterval> | null = null;
  private busyPromise: Promise<UpdateStatus> | null = null;

  constructor(
    configStore: ConfigStore,
    opts?: {
      pluginRoot?: string;
      currentVersion?: string;
    }
  ) {
    this.configStore = configStore;
    this.pluginRoot = opts?.pluginRoot
      ? path.resolve(opts.pluginRoot)
      : path.resolve(__dirname, '../..');

    // Only allow self-update when running inside an installed Antigravity plugin dir
    // (has top-level plugin.json + mcp_config.json, never inside a git source checkout).
    const hasPluginManifest =
      fs.existsSync(path.join(this.pluginRoot, 'plugin.json')) &&
      fs.existsSync(path.join(this.pluginRoot, 'mcp_config.json')) &&
      !fs.existsSync(path.join(this.pluginRoot, '.git'));
    this.canSelfUpdate = hasPluginManifest;

    let detectedVersion = opts?.currentVersion || '1.9.0';
    try {
      const manifestPath = fs.existsSync(path.join(this.pluginRoot, 'plugin.json'))
        ? path.join(this.pluginRoot, 'plugin.json')
        : path.join(this.pluginRoot, 'package.json');
      if (fs.existsSync(manifestPath)) {
        const parsed = JSON.parse(fs.readFileSync(manifestPath, 'utf8')) as {
          version?: string;
        };
        if (parsed.version) detectedVersion = parsed.version;
      }
    } catch {
      // fall back to default
    }
    this.currentVersion = detectedVersion;

    const cfg = configStore.get().update;
    this.status = {
      currentVersion: this.currentVersion,
      autoUpdate: cfg?.autoUpdate !== false,
      githubProxy: cfg?.githubProxy || '',
      state: 'idle',
      lastCheckedAt: cfg?.lastCheckedAt,
      canSelfUpdate: this.canSelfUpdate,
    };
  }

  getStatus(): UpdateStatus {
    const cfg = this.configStore.get().update;
    return {
      ...this.status,
      autoUpdate: cfg?.autoUpdate !== false,
      githubProxy: cfg?.githubProxy || '',
      lastCheckedAt: cfg?.lastCheckedAt ?? this.status.lastCheckedAt,
    };
  }

  startBackgroundScheduler(): void {
    if (this.initialTimer || this.periodicTimer) return;

    const runIfDue = () => {
      const cfg = this.configStore.get().update;
      if (cfg?.autoUpdate === false) return;
      const last = cfg?.lastCheckedAt ? Date.parse(cfg.lastCheckedAt) : 0;
      if (last && Date.now() - last < AUTO_CHECK_INTERVAL_MS) return;
      this.checkForUpdate({ manual: false, autoInstall: true }).catch(() => {});
    };

    // Delay first check so startup stays instantaneous
    this.initialTimer = setTimeout(runIfDue, 15_000);
    this.initialTimer.unref?.();

    this.periodicTimer = setInterval(runIfDue, AUTO_CHECK_INTERVAL_MS);
    this.periodicTimer.unref?.();
  }

  stopBackgroundScheduler(): void {
    if (this.initialTimer) {
      clearTimeout(this.initialTimer);
      this.initialTimer = null;
    }
    if (this.periodicTimer) {
      clearInterval(this.periodicTimer);
      this.periodicTimer = null;
    }
  }

  async checkForUpdate(opts?: {
    manual?: boolean;
    autoInstall?: boolean;
  }): Promise<UpdateStatus> {
    if (this.busyPromise) return this.busyPromise;

    const work = this.runCheck(Boolean(opts?.manual), Boolean(opts?.autoInstall));
    this.busyPromise = work;
    try {
      return await work;
    } finally {
      if (this.busyPromise === work) this.busyPromise = null;
    }
  }

  private async fetchLatestReleaseInfo(proxy: string): Promise<{
    tagName: string;
    releaseUrl: string;
    bundleUrl: string;
    checksumUrl?: string;
    releaseNotes?: string;
    publishedAt?: string;
  } | null> {
    const errors: string[] = [];

    // Tier 1 (Primary): GitHub web /releases/latest (NO 60 req/hr API rate limit, works with optional githubProxy)
    try {
      const targetUrl = applyGithubProxy(GITHUB_WEB_LATEST_RELEASE, proxy);
      const res = await fetchWithTimeout(
        targetUrl,
        {
          headers: {
            Accept: 'application/json',
            'User-Agent': `PaperRead-Updater/${this.currentVersion}`,
          },
          redirect: 'follow',
        },
        12_000
      );
      if (res.ok) {
        let tagName = extractTagFromReleaseUrl(res.url || '');
        const ct = res.headers.get('content-type') || '';
        if (!tagName && ct.includes('json')) {
          const j = (await res.json()) as { tag_name?: string; update_url?: string };
          tagName =
            (j.tag_name || '').trim() ||
            extractTagFromReleaseUrl(j.update_url || '') ||
            null;
        } else if (!tagName) {
          const text = await res.text();
          try {
            const j = JSON.parse(text) as { tag_name?: string; update_url?: string };
            tagName =
              (j.tag_name || '').trim() ||
              extractTagFromReleaseUrl(j.update_url || '') ||
              null;
          } catch {
            tagName = extractTagFromReleaseUrl(text);
          }
        }
        if (tagName) {
          const urls = buildReleaseUrls(tagName);
          return {
            tagName,
            releaseUrl: urls.releaseUrl,
            bundleUrl: urls.bundleUrl,
            checksumUrl: urls.checksumUrl,
          };
        }
      } else {
        errors.push(`GitHub Web HTTP ${res.status}`);
      }
    } catch (err) {
      errors.push(`GitHub Web: ${err instanceof Error ? err.message : String(err)}`);
    }

    // Tier 2 (Fallback): Official GitHub REST API (subject to 60 req/hr unauthenticated IP rate limit)
    try {
      const res = await fetchWithTimeout(
        GITHUB_LATEST_RELEASE_API,
        {
          headers: {
            Accept: 'application/vnd.github+json',
            'User-Agent': `PaperRead-Updater/${this.currentVersion}`,
          },
        },
        12_000
      );
      if (!res.ok) {
        throw new Error(`GitHub API HTTP ${res.status}`);
      }
      const data = (await res.json()) as GitHubReleasePayload;
      if (data.draft || data.prerelease || !data.tag_name) {
        return null;
      }
      const bundleAsset = data.assets?.find((a) => a.name === BUNDLE_ASSET_NAME);
      const checksumAsset = data.assets?.find((a) => a.name === CHECKSUM_ASSET_NAME);
      const urls = buildReleaseUrls(data.tag_name);
      return {
        tagName: data.tag_name,
        releaseUrl: data.html_url || urls.releaseUrl,
        bundleUrl: bundleAsset?.browser_download_url || urls.bundleUrl,
        checksumUrl: checksumAsset?.browser_download_url || urls.checksumUrl,
        releaseNotes: data.body || '',
        publishedAt: data.published_at,
      };
    } catch (err) {
      errors.push(err instanceof Error ? err.message : String(err));
    }

    throw new Error(
      `无法连接 GitHub 检查更新（${errors.join('；')}）。如遇网络限制，可在下方填写 GitHub 下载代理前缀后重试。`
    );
  }

  private async runCheck(manual: boolean, autoInstall: boolean): Promise<UpdateStatus> {
    const cfg = this.configStore.get().update;
    const autoEnabled = cfg?.autoUpdate !== false;
    const proxy = cfg?.githubProxy || '';
    if (!manual && !autoEnabled) {
      return this.getStatus();
    }

    this.status = {
      ...this.getStatus(),
      state: 'checking',
      error: undefined,
      message: '正在检查 GitHub 最新版本...',
    };

    try {
      const info = await this.fetchLatestReleaseInfo(proxy);
      const nowIso = new Date().toISOString();
      this.configStore.update({ update: { lastCheckedAt: nowIso } });

      if (!info) {
        this.status = {
          ...this.getStatus(),
          state: 'up_to_date',
          lastCheckedAt: nowIso,
          message: `当前已是最新版本 v${this.currentVersion}`,
        };
        return this.getStatus();
      }

      const latestVersion = normalizeSemver(info.tagName);

      if (compareSemver(latestVersion, this.currentVersion) <= 0) {
        this.status = {
          ...this.getStatus(),
          state: 'up_to_date',
          latestVersion,
          releaseUrl: info.releaseUrl,
          releaseNotes: info.releaseNotes || '',
          publishedAt: info.publishedAt,
          lastCheckedAt: nowIso,
          message: `当前已是最新版本（v${this.currentVersion}）`,
        };
        return this.getStatus();
      }

      this.status = {
        ...this.getStatus(),
        state: 'available',
        latestVersion,
        releaseUrl: info.releaseUrl,
        releaseNotes: info.releaseNotes || '',
        publishedAt: info.publishedAt,
        bundleUrl: info.bundleUrl,
        checksumUrl: info.checksumUrl,
        lastCheckedAt: nowIso,
        message: `发现新版本 v${latestVersion}`,
      };

      if (autoInstall && autoEnabled && this.canSelfUpdate && info.bundleUrl) {
        return await this.performInstall();
      }

      return this.getStatus();
    } catch (err) {
      this.status = {
        ...this.getStatus(),
        state: 'error',
        error: err instanceof Error ? err.message : String(err),
        message: `检查更新失败：${err instanceof Error ? err.message : String(err)}`,
      };
      return this.getStatus();
    }
  }

  async installLatestUpdate(): Promise<UpdateStatus> {
    if (this.busyPromise) return this.busyPromise;

    const work = (async () => {
      if (!this.status.bundleUrl || !this.status.latestVersion) {
        await this.runCheck(true, false);
      }
      if (this.status.state === 'up_to_date') {
        return this.getStatus();
      }
      return await this.performInstall();
    })();

    this.busyPromise = work;
    try {
      return await work;
    } finally {
      if (this.busyPromise === work) this.busyPromise = null;
    }
  }

  private async performInstall(): Promise<UpdateStatus> {
    if (!this.canSelfUpdate) {
      this.status = {
        ...this.getStatus(),
        state: 'error',
        error: '当前运行在源码开发目录，请使用 npm run deploy 本地更新。',
        message: '当前运行在源码目录，未执行覆盖安装。',
      };
      return this.getStatus();
    }

    const bundleUrl = this.status.bundleUrl;
    if (!bundleUrl) {
      this.status = {
        ...this.getStatus(),
        state: 'error',
        error: `最新 Release 未找到 ${BUNDLE_ASSET_NAME} 资产包。`,
        message: '无法自动安装：缺少发布包。',
      };
      return this.getStatus();
    }

    const proxy = this.configStore.get().update?.githubProxy || '';
    this.status = {
      ...this.getStatus(),
      state: 'downloading',
      error: undefined,
      message: `正在下载 PaperRead v${this.status.latestVersion}...`,
    };

    try {
      let expectedSha256: string | null = null;
      if (this.status.checksumUrl) {
        const sumRes = await fetchWithTimeout(
          applyGithubProxy(this.status.checksumUrl, proxy),
          { headers: { 'User-Agent': `PaperRead-Updater/${this.currentVersion}` } },
          15_000
        );
        if (sumRes.ok) {
          expectedSha256 = parseSha256Sums(await sumRes.text(), BUNDLE_ASSET_NAME);
        }
      }

      const dlRes = await fetchWithTimeout(
        applyGithubProxy(bundleUrl, proxy),
        { headers: { 'User-Agent': `PaperRead-Updater/${this.currentVersion}` } },
        60_000
      );
      if (!dlRes.ok) {
        throw new Error(`下载更新包失败 (HTTP ${dlRes.status})`);
      }

      const buf = Buffer.from(await dlRes.arrayBuffer());
      const installedVersion = this.installFromTarballBuffer(buf, expectedSha256);

      this.status = {
        ...this.getStatus(),
        state: 'updated_pending_reload',
        installedVersion,
        error: undefined,
        message: `已自动更新至 v${installedVersion}，刷新 MCP 服务或重开 Antigravity 后生效。`,
      };
      return this.getStatus();
    } catch (err) {
      this.status = {
        ...this.getStatus(),
        state: 'error',
        error: err instanceof Error ? err.message : String(err),
        message: `自动更新失败：${err instanceof Error ? err.message : String(err)}`,
      };
      return this.getStatus();
    }
  }

  /**
   * Verify optional SHA-256 checksum, extract tarball into a staging folder,
   * validate bundle integrity, and atomically swap files into pluginRoot
   * (rolling back completely on any failure).
   */
  installFromTarballBuffer(tarGzBuf: Buffer, expectedSha256?: string | null): string {
    if (!this.canSelfUpdate) {
      throw new Error('Cannot self-update outside an installed plugin directory.');
    }
    if (tarGzBuf.byteLength < 100) {
      throw new Error('Downloaded update archive is empty or truncated.');
    }

    if (expectedSha256) {
      const actual = crypto.createHash('sha256').update(tarGzBuf).digest('hex').toLowerCase();
      if (actual !== expectedSha256.toLowerCase()) {
        throw new Error(
          `SHA-256 校验失败（期望 ${expectedSha256.slice(0, 12)}…，实际 ${actual.slice(0, 12)}…），已中止更新。`
        );
      }
    }

    const workRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'paper-read-upd-'));
    const archivePath = path.join(workRoot, BUNDLE_ASSET_NAME);
    const stageDir = path.join(workRoot, 'stage');
    const backupDir = path.join(workRoot, 'backup');
    fs.mkdirSync(stageDir, { recursive: true });
    fs.mkdirSync(backupDir, { recursive: true });

    try {
      fs.writeFileSync(archivePath, tarGzBuf);
      execFileSync('tar', ['-xzf', archivePath, '-C', stageDir], { stdio: 'pipe' });

      // Support either flat archive or single top-level folder (e.g. paper-read/)
      let bundleDir = stageDir;
      if (!fs.existsSync(path.join(bundleDir, 'plugin.json'))) {
        const subdirs = fs
          .readdirSync(stageDir, { withFileTypes: true })
          .filter((d) => d.isDirectory());
        if (
          subdirs.length === 1 &&
          fs.existsSync(path.join(stageDir, subdirs[0].name, 'plugin.json'))
        ) {
          bundleDir = path.join(stageDir, subdirs[0].name);
        }
      }

      const requiredFiles = [
        'plugin.json',
        'mcp_config.json',
        'dist/server/index.js',
        'dist/ui/index.html',
      ];
      for (const rel of requiredFiles) {
        if (!fs.existsSync(path.join(bundleDir, rel))) {
          throw new Error(`更新包缺少关键文件：${rel}`);
        }
      }

      const nextManifest = JSON.parse(
        fs.readFileSync(path.join(bundleDir, 'plugin.json'), 'utf8')
      ) as { version?: string };
      const nextVersion = nextManifest.version || this.status.latestVersion || this.currentVersion;

      // 1. Back up existing managed entries (preserving symlinks metadata cleanly)
      const backedUp: string[] = [];
      for (const name of MANAGED_PLUGIN_ENTRIES) {
        const src = path.join(this.pluginRoot, name);
        const dst = path.join(bundleDir, name);
        if (!fs.existsSync(dst)) continue;
        try {
          fs.lstatSync(src);
          copyRecursive(src, path.join(backupDir, name));
          backedUp.push(name);
        } catch {
          // did not exist previously
        }
      }

      // 2. Replace managed entries with staged bundle (auto-rollback on error)
      try {
        for (const name of MANAGED_PLUGIN_ENTRIES) {
          const staged = path.join(bundleDir, name);
          if (!fs.existsSync(staged)) continue;
          const target = path.join(this.pluginRoot, name);
          removePathSafe(target);
          copyRecursive(staged, target);
        }

        const launcher = path.join(this.pluginRoot, 'bin', 'paper-read-server');
        if (fs.existsSync(launcher)) {
          fs.chmodSync(launcher, 0o755);
        }
      } catch (swapErr) {
        // Rollback
        for (const name of backedUp) {
          const target = path.join(this.pluginRoot, name);
          removePathSafe(target);
          copyRecursive(path.join(backupDir, name), target);
        }
        throw swapErr;
      }

      return nextVersion;
    } finally {
      fs.rmSync(workRoot, { recursive: true, force: true });
    }
  }
}
