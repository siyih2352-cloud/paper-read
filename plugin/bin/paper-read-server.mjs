#!/usr/bin/env node
import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

// Ensure standard Homebrew / user global CLI binary paths are available across macOS, Linux & Windows GUI launches
if (process.platform !== 'win32') {
  const extra = [
    '/opt/homebrew/bin',
    '/usr/local/bin',
    path.join(os.homedir(), '.volta', 'bin'),
    path.join(os.homedir(), '.local', 'bin'),
    '/usr/bin',
    '/bin',
  ];
  const current = (process.env.PATH || '').split(path.delimiter).filter(Boolean);
  const merged = Array.from(new Set([...extra, ...current]));
  process.env.PATH = merged.join(path.delimiter);
}

function isNode225OrNewer(verStr) {
  const clean = String(verStr || '').trim().replace(/^v/i, '');
  const [maj, min] = clean.split('.').map((n) => Number.parseInt(n, 10) || 0);
  return maj > 22 || (maj === 22 && min >= 5);
}

if (!isNode225OrNewer(process.versions.node)) {
  // On macOS/Linux GUI apps where /usr/local/bin/node may be an older Node, probe Homebrew / Volta Node >= 22.5
  if (process.platform !== 'win32' && !process.env.PAPERREAD_REEXEC_GUARD) {
    const candidates = [
      '/opt/homebrew/bin/node',
      '/usr/local/bin/node',
      path.join(os.homedir(), '.volta', 'bin', 'node'),
    ];
    for (const cand of candidates) {
      try {
        if (!fs.existsSync(cand) || fs.realpathSync(cand) === fs.realpathSync(process.execPath)) {
          continue;
        }
        const out = execFileSync(cand, ['-p', 'process.versions.node'], {
          encoding: 'utf8',
          timeout: 3000,
        }).trim();
        if (isNode225OrNewer(out)) {
          const child = spawn(cand, process.argv.slice(1), {
            stdio: 'inherit',
            env: { ...process.env, PAPERREAD_REEXEC_GUARD: '1' },
          });
          child.on('exit', (code, sig) => {
            if (sig) process.kill(process.pid, sig);
            else process.exit(code ?? 0);
          });
          await new Promise(() => {});
        }
      } catch {
        // try next candidate
      }
    }
  }
  console.error(
    `[paper-read] Requires Node.js >= 22.5 (with built-in node:sqlite); detected v${process.versions.node}.`
  );
  process.exit(1);
}

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const installedEntry = path.resolve(__dirname, '..', 'dist', 'server', 'index.js');
const repoEntry = path.resolve(__dirname, '..', '..', 'dist', 'server', 'index.js');
const entryPath = fs.existsSync(installedEntry) ? installedEntry : repoEntry;

const mod = await import(pathToFileURL(entryPath).href);
if (typeof mod.main !== 'function') {
  console.error(`[paper-read] Entry module ${entryPath} does not export main().`);
  process.exit(1);
}
await mod.main();
