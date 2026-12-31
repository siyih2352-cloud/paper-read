import {
  execFileSync,
  spawn,
  type ChildProcess,
  type SpawnOptions,
} from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type {
  AiEngineConfig,
  AiEngineProvider,
  AiEngineSummary,
  CliBinaryStatus,
  CliEngineKind,
  CliInstallJobStatus,
  PluginSettings,
} from '../shared/types.js';
import { expandHome } from './config.js';
import { normalizeOpenAiChatEndpoint } from './translator.js';

export interface CliDescriptor {
  kind: CliEngineKind;
  binName: string;
  label: string;
  subscriptionHint: string;
  installCmd: string;
  loginCmd: string;
  loginHint: string;
}

export const CLI_DESCRIPTORS: CliDescriptor[] = [
  {
    kind: 'agy',
    binName: 'agy',
    label: 'Antigravity CLI',
    subscriptionHint: 'Google 订阅',
    installCmd: 'curl -fsSL https://antigravity.google/cli/install.sh | bash',
    loginCmd: 'agy',
    loginHint: '打开终端运行 agy 登录',
  },
  {
    kind: 'claude',
    binName: 'claude',
    label: 'Claude Code',
    subscriptionHint: 'Claude 订阅',
    installCmd: 'npm install -g @anthropic-ai/claude-code',
    loginCmd: 'claude',
    loginHint: '打开终端运行 claude 登录',
  },
  {
    kind: 'codex',
    binName: 'codex',
    label: 'Codex CLI',
    subscriptionHint: 'ChatGPT 订阅',
    installCmd: 'npm install -g @openai/codex',
    loginCmd: 'codex login',
    loginHint: '打开终端运行 codex login 登录',
  },
  {
    kind: 'gemini',
    binName: 'gemini',
    label: 'Gemini CLI',
    subscriptionHint: 'Google 订阅',
    installCmd: 'npm install -g @google/gemini-cli',
    loginCmd: 'gemini',
    loginHint: '打开终端运行 gemini 登录',
  },
];

const ANSI_REGEX = /\x1B\[[0-?]*[ -/]*[@-~]|\x1B\][^\x07]*\x07/g;

export function stripAnsi(text: string): string {
  return text.replace(ANSI_REGEX, '');
}

function getExtraSearchDirs(): string[] {
  const home = os.homedir();
  const dirs: string[] = [];
  const rawPath = process.env.PATH || '';
  for (const seg of rawPath.split(path.delimiter)) {
    if (seg.trim()) dirs.push(seg.trim());
  }

  const standard = [
    '/opt/homebrew/bin',
    '/usr/local/bin',
    '/usr/bin',
    path.join(home, '.local', 'bin'),
    path.join(home, '.antigravity', 'bin'),
    path.join(home, '.claude', 'local'),
    path.join(home, '.npm-global', 'bin'),
    path.join(home, '.bun', 'bin'),
    path.join(home, '.volta', 'bin'),
    path.join(home, '.cargo', 'bin'),
    path.join(home, 'bin'),
  ];
  dirs.push(...standard);

  // Include nvm node bin dirs (newest first)
  const nvmDir = path.join(home, '.nvm', 'versions', 'node');
  try {
    if (fs.existsSync(nvmDir)) {
      const versions = fs
        .readdirSync(nvmDir)
        .filter((v) => v.startsWith('v'))
        .sort()
        .reverse();
      for (const v of versions.slice(0, 4)) {
        dirs.push(path.join(nvmDir, v, 'bin'));
      }
    }
  } catch {
    // ignore
  }

  return Array.from(new Set(dirs));
}

function isExecutableFile(filePath: string): boolean {
  try {
    const st = fs.statSync(filePath);
    if (!st.isFile()) return false;
    if (process.platform === 'win32') return true;
    fs.accessSync(filePath, fs.constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

export function resolveCliBinaryPath(
  kind: CliEngineKind,
  customPath?: string
): string {
  const custom = (customPath || '').trim();
  if (custom) {
    const expanded = expandHome(custom);
    if (isExecutableFile(expanded)) return expanded;
  }

  const desc = CLI_DESCRIPTORS.find((d) => d.kind === kind);
  if (!desc) return '';
  const candidates =
    process.platform === 'win32'
      ? [`${desc.binName}.cmd`, `${desc.binName}.exe`, desc.binName]
      : [desc.binName];

  for (const dir of getExtraSearchDirs()) {
    for (const name of candidates) {
      const full = path.join(dir, name);
      if (isExecutableFile(full)) return full;
    }
  }
  return '';
}

const versionCache = new Map<string, { version: string; checkedAt: number }>();

function probeCliVersion(binPath: string): string | undefined {
  const cached = versionCache.get(binPath);
  if (cached && Date.now() - cached.checkedAt < 60_000) {
    return cached.version || undefined;
  }
  try {
    const out = execFileSync(binPath, ['--version'], {
      encoding: 'utf8',
      timeout: 1800,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    const firstLine = stripAnsi(out)
      .split(/\r?\n/)
      .map((l) => l.trim())
      .find(Boolean);
    const ver = firstLine ? firstLine.slice(0, 48) : '';
    versionCache.set(binPath, { version: ver, checkedAt: Date.now() });
    return ver || undefined;
  } catch {
    versionCache.set(binPath, { version: '', checkedAt: Date.now() });
    return undefined;
  }
}

export function detectInstalledClis(
  aiEngine?: Partial<AiEngineConfig>,
  options?: { probeVersions?: boolean }
): CliBinaryStatus[] {
  return CLI_DESCRIPTORS.map((desc) => {
    const resolvedPath = resolveCliBinaryPath(desc.kind, aiEngine?.cliPaths?.[desc.kind]);
    const installed = Boolean(resolvedPath);
    const version =
      installed && options?.probeVersions ? probeCliVersion(resolvedPath) : undefined;
    return {
      kind: desc.kind,
      label: desc.label,
      subscriptionHint: desc.subscriptionHint,
      installed,
      resolvedPath,
      version,
      installCmd: desc.installCmd,
      loginCmd: desc.loginCmd,
      loginHint: desc.loginHint,
    };
  });
}

function getEffectiveOpenAiConfig(settings: PluginSettings): {
  baseUrl: string;
  apiKey: string;
  model: string;
} {
  const dedicated = settings.aiEngine?.openai;
  if (dedicated?.apiKey?.trim()) {
    return {
      baseUrl: dedicated.baseUrl?.trim() || 'https://api.openai.com/v1',
      apiKey: dedicated.apiKey.trim(),
      model: dedicated.model?.trim() || 'gpt-4o',
    };
  }
  if (settings.aiEngine?.useTranslationApiFallback !== false) {
    const tr = settings.translation?.openai;
    if (tr?.apiKey?.trim()) {
      return {
        baseUrl: tr.baseUrl?.trim() || 'https://api.openai.com/v1',
        apiKey: tr.apiKey.trim(),
        model: dedicated?.model?.trim() || tr.model?.trim() || 'gpt-4o-mini',
      };
    }
  }
  return { baseUrl: '', apiKey: '', model: '' };
}

function getEffectiveOllamaConfig(settings: PluginSettings): {
  baseUrl: string;
  model: string;
} {
  const dedicated = settings.aiEngine?.ollama;
  if (dedicated?.model?.trim()) {
    return {
      baseUrl: dedicated.baseUrl?.trim() || 'http://127.0.0.1:11434',
      model: dedicated.model.trim(),
    };
  }
  if (settings.aiEngine?.useTranslationApiFallback !== false) {
    const tr = settings.translation?.ollama;
    if (tr?.model?.trim()) {
      return {
        baseUrl: tr.baseUrl?.trim() || 'http://127.0.0.1:11434',
        model: tr.model.trim(),
      };
    }
  }
  return { baseUrl: '', model: '' };
}

export function summarizeAiEngine(
  settings: PluginSettings,
  options?: { probeVersions?: boolean }
): AiEngineSummary {
  const detectedClis = detectInstalledClis(settings.aiEngine, options);
  const preferred = settings.aiEngine?.provider || 'auto';
  const byKind = new Map(detectedClis.map((c) => [c.kind, c]));
  const openai = getEffectiveOpenAiConfig(settings);
  const ollama = getEffectiveOllamaConfig(settings);

  const checkProvider = (
    p: Exclude<AiEngineProvider, 'auto'>
  ): { provider: string; label: string } | null => {
    if (p === 'openai') {
      return openai.apiKey
        ? { provider: 'openai', label: `OpenAI API (${openai.model})` }
        : null;
    }
    if (p === 'ollama') {
      return ollama.model
        ? { provider: 'ollama', label: `Ollama (${ollama.model})` }
        : null;
    }
    const cli = byKind.get(p);
    if (cli?.installed) {
      const model = settings.aiEngine?.cliModels?.[p]?.trim();
      return {
        provider: p,
        label: model ? `${cli.label} · ${model}` : cli.label,
      };
    }
    return null;
  };

  if (preferred !== 'auto') {
    const picked = checkProvider(preferred);
    if (picked) {
      return {
        ready: true,
        activeProvider: picked.provider,
        activeLabel: picked.label,
        detectedClis,
      };
    }
    return {
      ready: false,
      activeProvider: preferred,
      activeLabel: `未就绪 (${preferred})`,
      detectedClis,
    };
  }

  const order: Array<Exclude<AiEngineProvider, 'auto'>> = [
    'agy',
    'claude',
    'codex',
    'gemini',
    'openai',
    'ollama',
  ];
  for (const cand of order) {
    const picked = checkProvider(cand);
    if (picked) {
      return {
        ready: true,
        activeProvider: picked.provider,
        activeLabel: picked.label,
        detectedClis,
      };
    }
  }

  return {
    ready: false,
    activeProvider: 'none',
    activeLabel: '未配置本地订阅 CLI 或 API',
    detectedClis,
  };
}

function buildEnhancedEnv(): NodeJS.ProcessEnv {
  const dirs = getExtraSearchDirs();
  return {
    ...process.env,
    PATH: dirs.join(path.delimiter),
    NO_COLOR: '1',
    CI: '1',
  };
}

function quoteWindowsCmdArg(arg: string): string {
  if (!arg) return '""';
  if (!/[\s"&|<>^()%!]/.test(arg)) return arg;
  const escaped = arg
    .replace(/(\\*)"/g, '$1$1\\"')
    .replace(/(\\+)$/, '$1$1');
  return `"${escaped}"`;
}

/**
 * Cross-platform safe subprocess spawner:
 * - On Windows, wraps `.cmd`/`.bat` npm shims (`claude.cmd`, `codex.cmd`, `gemini.cmd`, `agy.cmd`)
 *   via `cmd.exe /d /s /c` so Node 22 never throws `EINVAL` (CVE-2024-27980).
 * - On macOS/Linux, spawns with `detached: true` so the child forms its own process group
 *   and `killProcessTree` can cleanly reap all nested `curl`/`npm`/CLI descendants.
 */
function spawnCrossPlatform(
  binPath: string,
  args: string[],
  options: SpawnOptions
): ChildProcess {
  if (process.platform === 'win32' && /\.(cmd|bat)$/i.test(binPath)) {
    const comspec = process.env.ComSpec || 'cmd.exe';
    const cmdLine = `"${quoteWindowsCmdArg(binPath)} ${args.map(quoteWindowsCmdArg).join(' ')}"`;
    return spawn(comspec, ['/d', '/s', '/c', cmdLine], {
      ...options,
      windowsVerbatimArguments: true,
      windowsHide: true,
    });
  }
  return spawn(binPath, args, {
    ...options,
    ...(process.platform !== 'win32' ? { detached: true } : { windowsHide: true }),
  });
}

function killProcessTree(child: ChildProcess): void {
  const pid = child.pid;
  if (!pid) return;

  if (process.platform === 'win32') {
    try {
      spawn('taskkill', ['/pid', String(pid), '/T', '/F'], {
        stdio: 'ignore',
        windowsHide: true,
      }).unref();
    } catch {
      try {
        child.kill('SIGTERM');
      } catch {
        // ignore
      }
    }
    return;
  }

  // Unix: signal negative PID to terminate the entire process group (-pgid)
  try {
    process.kill(-pid, 'SIGTERM');
  } catch {
    try {
      child.kill('SIGTERM');
    } catch {
      // ignore
    }
  }
  setTimeout(() => {
    try {
      process.kill(-pid, 'SIGKILL');
    } catch {
      try {
        if (!child.killed) child.kill('SIGKILL');
      } catch {
        // ignore
      }
    }
  }, 1500).unref();
}

function runSubprocessWithStdin(params: {
  binPath: string;
  args: string[];
  stdinText: string;
  cwd?: string;
  timeoutMs: number;
  signal?: AbortSignal;
}): Promise<{ stdout: string; stderr: string; exitCode: number }> {
  return new Promise((resolve, reject) => {
    if (params.signal?.aborted) {
      reject(new Error('任务已取消'));
      return;
    }

    const child = spawnCrossPlatform(params.binPath, params.args, {
      cwd: params.cwd || os.tmpdir(),
      env: buildEnhancedEnv(),
      stdio: ['pipe', 'pipe', 'pipe'],
    });

    const stdoutChunks: Buffer[] = [];
    const stderrChunks: Buffer[] = [];
    let settled = false;

    const cleanup = () => {
      clearTimeout(timer);
      params.signal?.removeEventListener('abort', onAbort);
    };

    const killChild = () => {
      killProcessTree(child);
    };

    const onAbort = () => {
      if (settled) return;
      settled = true;
      cleanup();
      killChild();
      reject(new Error('任务已被用户取消'));
    };

    params.signal?.addEventListener('abort', onAbort, { once: true });

    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      cleanup();
      killChild();
      reject(
        new Error(
          `CLI 执行超时（超过 ${Math.round(params.timeoutMs / 1000)} 秒），可在「设置 → AI 引擎」调大超时时间。`
        )
      );
    }, params.timeoutMs);

    child.stdout?.on('data', (chunk: Buffer) => stdoutChunks.push(chunk));
    child.stderr?.on('data', (chunk: Buffer) => stderrChunks.push(chunk));

    child.on('error', (err) => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(new Error(`无法启动 CLI (${params.binPath}): ${err.message}`));
    });

    child.on('close', (code) => {
      if (settled) return;
      settled = true;
      cleanup();
      resolve({
        stdout: stripAnsi(Buffer.concat(stdoutChunks).toString('utf8')).trim(),
        stderr: stripAnsi(Buffer.concat(stderrChunks).toString('utf8')).trim(),
        exitCode: code ?? 1,
      });
    });

    try {
      child.stdin?.write(params.stdinText, 'utf8');
      child.stdin?.end();
    } catch {
      // Ignore EPIPE if process exited immediately
    }
  });
}

async function runCliProvider(params: {
  kind: CliEngineKind;
  binPath: string;
  model?: string;
  systemPrompt: string;
  userPrompt: string;
  shortDirective: string;
  timeoutMs: number;
  signal?: AbortSignal;
}): Promise<string> {
  const combinedInput = `${params.systemPrompt}\n\n---\n\n${params.userPrompt}`;

  if (params.kind === 'codex') {
    const outFile = path.join(
      os.tmpdir(),
      `paperread-codex-${Date.now()}-${crypto.randomBytes(4).toString('hex')}.txt`
    );
    try {
      const args = ['exec', '--skip-git-repo-check', '--sandbox', 'read-only'];
      if (params.model) args.push('-m', params.model);
      args.push('-o', outFile, '-');

      const res = await runSubprocessWithStdin({
        binPath: params.binPath,
        args,
        stdinText: combinedInput,
        timeoutMs: params.timeoutMs,
        signal: params.signal,
      });

      const fileOut = fs.existsSync(outFile)
        ? stripAnsi(fs.readFileSync(outFile, 'utf8')).trim()
        : '';
      if (res.exitCode !== 0 && !fileOut) {
        throw new Error(
          `Codex CLI 返回退出码 ${res.exitCode}：${(res.stderr || res.stdout || '请确认已运行 codex login').slice(0, 360)}`
        );
      }
      return fileOut || res.stdout;
    } finally {
      try {
        if (fs.existsSync(outFile)) fs.unlinkSync(outFile);
      } catch {
        // ignore
      }
    }
  }

  if (params.kind === 'claude') {
    const args: string[] = [];
    if (params.model) args.push('--model', params.model);
    args.push('-p', params.shortDirective, '--output-format', 'text');

    const res = await runSubprocessWithStdin({
      binPath: params.binPath,
      args,
      stdinText: combinedInput,
      timeoutMs: params.timeoutMs,
      signal: params.signal,
    });
    if (res.exitCode !== 0 && !res.stdout) {
      throw new Error(
        `Claude Code CLI 返回退出码 ${res.exitCode}：${(res.stderr || '请确认已在终端运行 claude 完成订阅登录').slice(0, 360)}`
      );
    }
    return res.stdout;
  }

  if (params.kind === 'gemini') {
    const args: string[] = [];
    if (params.model) args.push('-m', params.model);
    args.push('-p', params.shortDirective);

    const res = await runSubprocessWithStdin({
      binPath: params.binPath,
      args,
      stdinText: combinedInput,
      timeoutMs: params.timeoutMs,
      signal: params.signal,
    });
    if (res.exitCode !== 0 && !res.stdout) {
      throw new Error(
        `Gemini CLI 返回退出码 ${res.exitCode}：${(res.stderr || '请确认已在终端运行 gemini 完成 Google 登录').slice(0, 360)}`
      );
    }
    return res.stdout;
  }

  // Antigravity CLI (agy): `-p <prompt>` takes the full prompt argument directly and does NOT
  // merge piped stdin when a prompt argument is provided. Always pass the complete context via `-p`
  // with `--disable-slash-commands` so `/grill-me` or `/...` tokens in prompts never trigger expansion.
  const agyPrompt =
    combinedInput.length > 108_000
      ? `${combinedInput.slice(0, 107_800)}\n\n[Truncated to fit CLI argument limit]`
      : combinedInput;
  const args: string[] = ['--disable-slash-commands', '--output-format', 'text'];
  if (params.model) args.push('--model', params.model);
  args.push('-p', agyPrompt);

  const res = await runSubprocessWithStdin({
    binPath: params.binPath,
    args,
    stdinText: '',
    timeoutMs: params.timeoutMs,
    signal: params.signal,
  });
  if (res.exitCode !== 0 && !res.stdout) {
    throw new Error(
      `Antigravity CLI (agy) 返回退出码 ${res.exitCode}：${(res.stderr || '请确认已在终端运行 agy 完成登录').slice(0, 360)}`
    );
  }
  return res.stdout;
}

async function runOpenAiProvider(params: {
  baseUrl: string;
  apiKey: string;
  model: string;
  systemPrompt: string;
  userPrompt: string;
  timeoutMs: number;
  signal?: AbortSignal;
}): Promise<string> {
  const endpoint = normalizeOpenAiChatEndpoint(params.baseUrl);
  const controller = new AbortController();
  const onOuterAbort = () => controller.abort();
  params.signal?.addEventListener('abort', onOuterAbort, { once: true });
  const timer = setTimeout(() => controller.abort(), params.timeoutMs);

  try {
    const res = await fetch(endpoint, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${params.apiKey}`,
      },
      body: JSON.stringify({
        model: params.model,
        temperature: 0.3,
        messages: [
          { role: 'system', content: params.systemPrompt },
          { role: 'user', content: params.userPrompt },
        ],
      }),
      signal: controller.signal,
    });

    if (!res.ok) {
      const errText = await res.text().catch(() => '');
      throw new Error(`OpenAI API 请求失败 (${res.status}): ${errText.slice(0, 260)}`);
    }

    const data = (await res.json()) as {
      choices?: Array<{ message?: { content?: string } }>;
    };
    const text = data.choices?.[0]?.message?.content?.trim() || '';
    if (!text) throw new Error('OpenAI API 返回了空内容');
    return text;
  } finally {
    clearTimeout(timer);
    params.signal?.removeEventListener('abort', onOuterAbort);
  }
}

async function runOllamaProvider(params: {
  baseUrl: string;
  model: string;
  systemPrompt: string;
  userPrompt: string;
  timeoutMs: number;
  signal?: AbortSignal;
}): Promise<string> {
  const endpoint = `${params.baseUrl.replace(/\/+$/, '')}/api/chat`;
  const controller = new AbortController();
  const onOuterAbort = () => controller.abort();
  params.signal?.addEventListener('abort', onOuterAbort, { once: true });
  const timer = setTimeout(() => controller.abort(), params.timeoutMs);

  try {
    const res = await fetch(endpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        model: params.model,
        stream: false,
        messages: [
          { role: 'system', content: params.systemPrompt },
          { role: 'user', content: params.userPrompt },
        ],
      }),
      signal: controller.signal,
    });

    if (!res.ok) {
      const errText = await res.text().catch(() => '');
      throw new Error(`Ollama 请求失败 (${res.status}): ${errText.slice(0, 260)}`);
    }
    const data = (await res.json()) as { message?: { content?: string } };
    const text = data.message?.content?.trim() || '';
    if (!text) throw new Error('Ollama 返回了空内容');
    return text;
  } finally {
    clearTimeout(timer);
    params.signal?.removeEventListener('abort', onOuterAbort);
  }
}

export async function runAiCompletion(params: {
  settings: PluginSettings;
  systemPrompt: string;
  userPrompt: string;
  shortDirective: string;
  overrideProvider?: AiEngineProvider;
  timeoutMs?: number;
  signal?: AbortSignal;
}): Promise<{ text: string; providerUsed: string; providerLabel: string }> {
  const effectiveSettings: PluginSettings = params.overrideProvider
    ? {
        ...params.settings,
        aiEngine: {
          ...params.settings.aiEngine,
          provider: params.overrideProvider,
        },
      }
    : params.settings;

  const summary = summarizeAiEngine(effectiveSettings);
  if (!summary.ready) {
    throw new Error(
      '尚未检测到可用的本地订阅 CLI（agy / claude / codex / gemini）或 API 引擎。请打开「设置 → AI 引擎」安装任一订阅 CLI 或配置 OpenAI / Ollama。'
    );
  }

  const timeoutMs =
    params.timeoutMs ?? Math.max(30, effectiveSettings.aiEngine?.timeoutSec ?? 240) * 1000;
  const active = summary.activeProvider as Exclude<AiEngineProvider, 'auto'>;

  if (active === 'openai') {
    const cfg = getEffectiveOpenAiConfig(effectiveSettings);
    const text = await runOpenAiProvider({
      baseUrl: cfg.baseUrl,
      apiKey: cfg.apiKey,
      model: cfg.model,
      systemPrompt: params.systemPrompt,
      userPrompt: params.userPrompt,
      timeoutMs,
      signal: params.signal,
    });
    return { text, providerUsed: 'openai', providerLabel: summary.activeLabel };
  }

  if (active === 'ollama') {
    const cfg = getEffectiveOllamaConfig(effectiveSettings);
    const text = await runOllamaProvider({
      baseUrl: cfg.baseUrl,
      model: cfg.model,
      systemPrompt: params.systemPrompt,
      userPrompt: params.userPrompt,
      timeoutMs,
      signal: params.signal,
    });
    return { text, providerUsed: 'ollama', providerLabel: summary.activeLabel };
  }

  const cli = summary.detectedClis.find((c) => c.kind === active);
  if (!cli?.installed || !cli.resolvedPath) {
    throw new Error(`未找到可执行文件：${active}`);
  }

  const text = await runCliProvider({
    kind: active,
    binPath: cli.resolvedPath,
    model: effectiveSettings.aiEngine?.cliModels?.[active]?.trim() || undefined,
    systemPrompt: params.systemPrompt,
    userPrompt: params.userPrompt,
    shortDirective: params.shortDirective,
    timeoutMs,
    signal: params.signal,
  });

  if (!text.trim()) {
    throw new Error(`${cli.label} 未返回有效内容，请检查该 CLI 是否已完成登录或网络连接。`);
  }

  return { text, providerUsed: active, providerLabel: summary.activeLabel };
}

export async function testAiEngineConnection(
  settings: PluginSettings,
  overrideProvider?: AiEngineProvider
): Promise<{ ok: boolean; providerLabel: string; reply: string; elapsedMs: number }> {
  const start = Date.now();
  const res = await runAiCompletion({
    settings,
    overrideProvider,
    systemPrompt: 'You are a connectivity test assistant. Reply briefly.',
    userPrompt: 'Respond with exactly: PaperRead AI Engine OK',
    shortDirective: 'Respond with exactly: PaperRead AI Engine OK',
    timeoutMs: 45_000,
  });
  return {
    ok: true,
    providerLabel: res.providerLabel,
    reply: res.text.slice(0, 120),
    elapsedMs: Date.now() - start,
  };
}

// ---- Async Subscription CLI Background Installer & One-Click Terminal Login ----

interface InternalInstallJob {
  status: CliInstallJobStatus;
  kill: () => void;
}

export class CliInstallManager {
  private readonly jobs = new Map<CliEngineKind, InternalInstallJob>();

  getStatus(kind: CliEngineKind): CliInstallJobStatus {
    const entry = this.jobs.get(kind);
    if (!entry) {
      return {
        kind,
        status: 'idle',
        progress: 0,
        stageMessage: '',
        logTail: '',
      };
    }
    return { ...entry.status };
  }

  listStatuses(): Record<CliEngineKind, CliInstallJobStatus> {
    return {
      agy: this.getStatus('agy'),
      claude: this.getStatus('claude'),
      codex: this.getStatus('codex'),
      gemini: this.getStatus('gemini'),
    };
  }

  cancelInstall(kind: CliEngineKind): CliInstallJobStatus {
    const entry = this.jobs.get(kind);
    if (entry && entry.status.status === 'running') {
      entry.kill();
      entry.status.status = 'cancelled';
      entry.status.stageMessage = '已取消安装';
      entry.status.completedAt = new Date().toISOString();
    }
    return this.getStatus(kind);
  }

  startInstall(kind: CliEngineKind): CliInstallJobStatus {
    const existing = this.jobs.get(kind);
    if (existing && existing.status.status === 'running') {
      return { ...existing.status };
    }

    const desc = CLI_DESCRIPTORS.find((d) => d.kind === kind);
    if (!desc) throw new Error(`Unsupported CLI: ${kind}`);

    const startedAt = new Date().toISOString();
    const status: CliInstallJobStatus = {
      kind,
      status: 'running',
      progress: 10,
      stageMessage: '正在准备安装环境…',
      logTail: '',
      startedAt,
    };

    const isWin = process.platform === 'win32';
    let cmd = '/bin/bash';
    let args: string[] = ['-lc', desc.installCmd];

    if (isWin) {
      if (kind === 'agy') {
        cmd = 'powershell.exe';
        args = [
          '-NoProfile',
          '-ExecutionPolicy',
          'Bypass',
          '-Command',
          'irm https://antigravity.google/cli/install.ps1 | iex',
        ];
      } else {
        cmd = 'cmd.exe';
        args = ['/c', desc.installCmd];
      }
    }

    const child = spawnCrossPlatform(cmd, args, {
      cwd: os.homedir(),
      env: buildEnhancedEnv(),
      stdio: ['ignore', 'pipe', 'pipe'],
    });

    let settled = false;
    const recentLines: string[] = [];

    const appendOutput = (chunk: Buffer) => {
      const text = stripAnsi(chunk.toString('utf8'));
      const lines = text
        .split(/[\r\n]+/)
        .map((l) => l.trim())
        .filter(Boolean);
      for (const l of lines) {
        recentLines.push(l);
        if (recentLines.length > 6) recentLines.shift();
      }
      status.logTail = recentLines.slice(-2).join(' · ').slice(0, 180);

      const lower = text.toLowerCase();
      if (lower.includes('download') || lower.includes('fetch') || lower.includes('curl')) {
        status.progress = Math.max(status.progress, 35);
        status.stageMessage = '正在下载安装包…';
      } else if (
        lower.includes('extract') ||
        lower.includes('unpack') ||
        lower.includes('reify') ||
        lower.includes('added ')
      ) {
        status.progress = Math.max(status.progress, 70);
        status.stageMessage = '正在解压并写入可执行文件…';
      } else if (lower.includes('install') || lower.includes('link')) {
        status.progress = Math.max(status.progress, 55);
        status.stageMessage = '正在安装中…';
      } else if (status.progress < 85) {
        status.progress = Math.min(85, status.progress + 3);
      }
    };

    // Gentle time-based progress pulse while npm/curl works silently
    const pulseTimer = setInterval(() => {
      if (status.status !== 'running') {
        clearInterval(pulseTimer);
        return;
      }
      if (status.progress < 88) {
        status.progress = Math.min(88, status.progress + 4);
      }
    }, 2500);
    pulseTimer.unref();

    const kill = () => {
      clearInterval(pulseTimer);
      killProcessTree(child);
    };

    const timeoutTimer = setTimeout(() => {
      if (settled) return;
      settled = true;
      kill();
      status.status = 'failed';
      status.error = '安装超时（超过 5 分钟），请检查网络连接。';
      status.stageMessage = '安装超时';
      status.completedAt = new Date().toISOString();
    }, 300_000);
    timeoutTimer.unref();

    child.stdout?.on('data', appendOutput);
    child.stderr?.on('data', appendOutput);

    child.on('error', (err) => {
      if (settled) return;
      settled = true;
      clearInterval(pulseTimer);
      clearTimeout(timeoutTimer);
      status.status = 'failed';
      status.error = err.message;
      status.stageMessage = '启动安装失败';
      status.completedAt = new Date().toISOString();
    });

    child.on('close', (code) => {
      if (settled) return;
      settled = true;
      clearInterval(pulseTimer);
      clearTimeout(timeoutTimer);

      if (status.status === 'cancelled') return;

      versionCache.clear();
      const resolved = resolveCliBinaryPath(kind);
      if (code === 0 || resolved) {
        status.status = 'done';
        status.progress = 100;
        status.stageMessage = resolved ? '安装完成，请点击「去登录」' : '安装完成';
        status.completedAt = new Date().toISOString();
      } else {
        status.status = 'failed';
        status.error =
          recentLines.slice(-2).join(' | ') || `安装命令退出码 ${code ?? 1}`;
        status.stageMessage = '安装失败';
        status.completedAt = new Date().toISOString();
      }
    });

    this.jobs.set(kind, { status, kill });
    return { ...status };
  }
}

export function launchCliTerminalLogin(
  kind: CliEngineKind,
  customPath?: string
): { launched: boolean; command: string; message: string } {
  const desc = CLI_DESCRIPTORS.find((d) => d.kind === kind);
  if (!desc) throw new Error(`Unsupported CLI: ${kind}`);
  const binPath = resolveCliBinaryPath(kind, customPath);
  const fullCmd =
    binPath && kind === 'codex'
      ? `"${binPath}" login`
      : binPath
        ? `"${binPath}"`
        : desc.loginCmd;

  if (process.platform === 'darwin') {
    const escapedForAppleScript = fullCmd.replace(/\\/g, '\\\\').replace(/"/g, '\\"');
    const script = [
      'tell application "Terminal"',
      '  activate',
      `  do script "${escapedForAppleScript}"`,
      'end tell',
    ].join('\n');
    try {
      execFileSync('osascript', ['-e', script], { timeout: 5000, stdio: 'ignore' });
      return {
        launched: true,
        command: fullCmd,
        message: `已在终端启动 ${desc.label} 登录，请在浏览器完成订阅授权`,
      };
    } catch {
      return {
        launched: false,
        command: desc.loginCmd,
        message: `请打开终端运行：${desc.loginCmd}`,
      };
    }
  }

  return {
    launched: false,
    command: desc.loginCmd,
    message: `请在终端运行：${desc.loginCmd}`,
  };
}
