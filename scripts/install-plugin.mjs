import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const projectRoot = path.resolve(__dirname, '..');
const targetDir = path.join(os.homedir(), '.gemini', 'config', 'plugins', 'paper-read');

function copyRecursive(src, dst) {
  const st = fs.statSync(src);
  if (st.isDirectory()) {
    fs.mkdirSync(dst, { recursive: true });
    for (const entry of fs.readdirSync(src)) {
      if (entry === '.DS_Store') continue;
      copyRecursive(path.join(src, entry), path.join(dst, entry));
    }
  } else {
    fs.mkdirSync(path.dirname(dst), { recursive: true });
    fs.copyFileSync(src, dst);
  }
}

fs.mkdirSync(targetDir, { recursive: true });

// 1. Copy plugin manifest, mcp_config, assets, skills, bin, README
copyRecursive(path.join(projectRoot, 'plugin'), targetDir);

// 2. Copy compiled dist/server, dist/shared, dist/ui
const distDst = path.join(targetDir, 'dist');
fs.rmSync(distDst, { recursive: true, force: true });
copyRecursive(path.join(projectRoot, 'dist', 'server'), path.join(distDst, 'server'));
copyRecursive(path.join(projectRoot, 'dist', 'shared'), path.join(distDst, 'shared'));
copyRecursive(path.join(projectRoot, 'dist', 'ui'), path.join(distDst, 'ui'));

// 3. Copy package.json (needed for "type": "module")
fs.copyFileSync(path.join(projectRoot, 'package.json'), path.join(targetDir, 'package.json'));

// 4. Link node_modules (fast & always in sync with build deps)
const nmDst = path.join(targetDir, 'node_modules');
const nmSrc = path.join(projectRoot, 'node_modules');
try {
  const lstat = fs.lstatSync(nmDst);
  if (lstat.isSymbolicLink() || lstat.isFile()) fs.unlinkSync(nmDst);
  else fs.rmSync(nmDst, { recursive: true, force: true });
} catch {
  // does not exist yet
}
fs.symlinkSync(nmSrc, nmDst, 'dir');

// 5. Make launchers executable & mark as local developer installation so auto-updater never overwrites it
for (const binName of ['paper-read-server', 'paper-read-server.mjs']) {
  const launcher = path.join(targetDir, 'bin', binName);
  if (fs.existsSync(launcher)) {
    fs.chmodSync(launcher, 0o755);
  }
}
fs.writeFileSync(
  path.join(targetDir, '.dev-install'),
  JSON.stringify(
    {
      installedFrom: projectRoot,
      installedAt: new Date().toISOString(),
    },
    null,
    2
  ) + '\n',
  'utf8'
);

// 6. Initialize default ~/PaperRead vault skeleton if not present
const defaultVault = path.join(os.homedir(), 'PaperRead');
fs.mkdirSync(path.join(defaultVault, 'papers'), { recursive: true });
fs.mkdirSync(path.join(defaultVault, 'notes'), { recursive: true });
const agentsPath = path.join(defaultVault, 'AGENTS.md');
if (!fs.existsSync(agentsPath)) {
  fs.writeFileSync(
    agentsPath,
    [
      '# PaperRead Research Vault',
      '',
      'Agentero-compatible research workspace managed by PaperRead:',
      '- `papers/<topic>/<paper-id>/`: PDF, `NOTES.md`, optional `PAPER.md`, and `marks/*.json`.',
      '- `notes/`: Cross-paper concept notes with `[[wikilink]]` references.',
      '',
    ].join('\n'),
    'utf8'
  );
}

console.log(`Installed PaperRead plugin to: ${targetDir}`);
console.log(`Default Vault ready at: ${defaultVault}`);
