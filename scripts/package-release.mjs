import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const projectRoot = path.resolve(__dirname, '..');
const outDir = path.join(projectRoot, 'release-dist');

function copyRecursive(src, dst) {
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

function collectProductionDeps() {
  const raw = execFileSync(
    'npm',
    ['ls', '--omit=dev', '--all', '--parseable'],
    { cwd: projectRoot, encoding: 'utf8' }
  );
  const nmRoot = path.join(projectRoot, 'node_modules');
  const relDirs = new Set();
  for (const line of raw.split(/\r?\n/)) {
    const p = line.trim();
    if (!p || !p.startsWith(nmRoot + path.sep)) continue;
    const rel = path.relative(nmRoot, p);
    if (rel && !rel.startsWith('..')) {
      relDirs.add(rel);
    }
  }
  return [...relDirs].sort();
}

const pkg = JSON.parse(fs.readFileSync(path.join(projectRoot, 'package.json'), 'utf8'));
const stageRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'paper-read-pkg-'));

try {
  // 1. Copy plugin manifest, mcp_config, assets, skills, bin, README
  copyRecursive(path.join(projectRoot, 'plugin'), stageRoot);

  // 2. Copy compiled dist/server, dist/shared, dist/ui
  copyRecursive(path.join(projectRoot, 'dist', 'server'), path.join(stageRoot, 'dist', 'server'));
  copyRecursive(path.join(projectRoot, 'dist', 'shared'), path.join(stageRoot, 'dist', 'shared'));
  copyRecursive(path.join(projectRoot, 'dist', 'ui'), path.join(stageRoot, 'dist', 'ui'));

  // 3. Copy package.json
  fs.copyFileSync(path.join(projectRoot, 'package.json'), path.join(stageRoot, 'package.json'));

  // 4. Copy only production runtime dependencies into stageRoot/node_modules
  // Skip platform-specific @napi-rs/canvas* (unused by Node text extraction; UI renders in browser)
  const prodDeps = collectProductionDeps().filter(
    (rel) => !rel.startsWith('@napi-rs/canvas') && rel !== '@napi-rs'
  );
  const nmSrc = path.join(projectRoot, 'node_modules');
  const nmDst = path.join(stageRoot, 'node_modules');
  fs.mkdirSync(nmDst, { recursive: true });
  for (const rel of prodDeps) {
    const src = path.join(nmSrc, rel);
    const dst = path.join(nmDst, rel);
    if (fs.existsSync(src)) {
      copyRecursive(src, dst);
    }
  }

  // 4b. Stability-safe pruning: remove ONLY verified non-runtime files (sourcemaps, .d.ts, unused pdfjs-dist browser bundles, zod TS test sources)
  // Strictly preserves pdfjs-dist/legacy/build/, cmaps/, standard_fonts/, and all runtime JS/CJS entrypoints.
  const pdfjsDst = path.join(nmDst, 'pdfjs-dist');
  for (const unusedSub of ['web', 'build', 'image_decoders', 'wasm', path.join('legacy', 'web'), path.join('legacy', 'image_decoders')]) {
    fs.rmSync(path.join(pdfjsDst, unusedSub), { recursive: true, force: true });
  }
  // zod ships hundreds of unused TypeScript tests/benchmarks under zod/src; runtime uses index.js/v3/v4/v4-mini
  fs.rmSync(path.join(nmDst, 'zod', 'src'), { recursive: true, force: true });

  const pruneNonRuntimeFiles = (dir) => {
    if (!fs.existsSync(dir)) return;
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        pruneNonRuntimeFiles(full);
      } else if (
        entry.name.endsWith('.map') ||
        entry.name.endsWith('.d.ts') ||
        entry.name.endsWith('.d.mts') ||
        entry.name.endsWith('.d.cts')
      ) {
        fs.rmSync(full, { force: true });
      }
    }
  };
  pruneNonRuntimeFiles(nmDst);

  // 5. Ensure launcher is executable
  const launcher = path.join(stageRoot, 'bin', 'paper-read-server');
  if (fs.existsSync(launcher)) {
    fs.chmodSync(launcher, 0o755);
  }

  // 5b. Isolated self-contained runtime smoke test (runs inside os.tmpdir() with zero fallback to repo node_modules)
  const requiredRuntimeFiles = [
    'plugin.json',
    'mcp_config.json',
    'package.json',
    'dist/server/index.js',
    'dist/ui/index.html',
    'node_modules/zod/package.json',
    'node_modules/@modelcontextprotocol/sdk/package.json',
    'node_modules/pdfjs-dist/package.json',
  ];
  for (const rel of requiredRuntimeFiles) {
    if (!fs.existsSync(path.join(stageRoot, rel))) {
      throw new Error(`Release bundle integrity check failed — missing ${rel}`);
    }
  }
  execFileSync(
    process.execPath,
    [
      '-e',
      [
        "const { z } = await import('zod');",
        "if (typeof z?.string !== 'function') throw new Error('zod import failed');",
        "await import('@modelcontextprotocol/sdk/server/mcp.js');",
        "await import('./dist/server/pdf-extract.js');",
        "await import('./dist/server/index.js');",
      ].join(' '),
    ],
    { cwd: stageRoot, stdio: 'pipe' }
  );

  // 6. Create tarball & SHA256SUMS.txt
  fs.rmSync(outDir, { recursive: true, force: true });
  fs.mkdirSync(outDir, { recursive: true });

  const bundleName = 'paper-read-bundle.tar.gz';
  const bundlePath = path.join(outDir, bundleName);
  execFileSync('tar', ['-czf', bundlePath, '-C', stageRoot, '.'], { stdio: 'inherit' });

  const buf = fs.readFileSync(bundlePath);
  const sha256 = crypto.createHash('sha256').update(buf).digest('hex');
  const sumsPath = path.join(outDir, 'SHA256SUMS.txt');
  fs.writeFileSync(sumsPath, `${sha256}  ${bundleName}\n`, 'utf8');

  console.log(`Packaged PaperRead v${pkg.version}:`);
  console.log(`  Bundle: ${bundlePath} (${(buf.byteLength / 1048576).toFixed(2)} MB)`);
  console.log(`  SHA256: ${sha256}`);
  console.log(`  Prod deps included: ${prodDeps.length}`);
} finally {
  fs.rmSync(stageRoot, { recursive: true, force: true });
}
