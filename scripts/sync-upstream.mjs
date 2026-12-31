import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { repoRoot } from './vite-plugins.mjs';

const repo = 'https://github.com/bvisible/mcp-ssh-manager.git';
const upstreamDir = path.join(repoRoot, 'upstream');
const targetUi = path.join(upstreamDir, 'ui');

function parseArgs(argv) {
  const args = { from: undefined, tag: undefined, build: true };
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === '--from') args.from = path.resolve(argv[++index] ?? '');
    else if (arg === '--tag') args.tag = argv[++index];
    else if (arg === '--no-build') args.build = false;
    else if (arg === '--help' || arg === '-h') {
      console.log(`Usage:
  node scripts/sync-upstream.mjs                       # print the currently vendored upstream revision
  node scripts/sync-upstream.mjs --tag v4.10.0         # fetch a tag from GitHub, replace upstream/ui, rebuild
  node scripts/sync-upstream.mjs --from /path/to/repo  # same, from a local mcp-ssh-manager checkout
  --no-build                                           # sync only; run "npm run build" yourself`);
      process.exit(0);
    } else {
      throw new Error(`unknown argument: ${arg}`);
    }
  }
  return args;
}

function readJson(file) {
  return JSON.parse(fs.readFileSync(file, 'utf8'));
}

function copyTree(source, destination) {
  fs.rmSync(destination, { recursive: true, force: true });
  fs.mkdirSync(destination, { recursive: true });
  fs.cpSync(source, destination, {
    recursive: true,
    dereference: false,
    filter: (entry) => {
      const base = path.basename(entry);
      if (base === 'node_modules' || base === 'dist' || base === 'package-lock.json' || base === '.DS_Store') return false;
      return true;
    },
  });
}

function currentMetadata() {
  const metaFile = path.join(upstreamDir, '.upstream.json');
  if (!fs.existsSync(metaFile)) return undefined;
  return readJson(metaFile);
}

const args = parseArgs(process.argv.slice(2));
if (!args.from && !args.tag) {
  const meta = currentMetadata();
  const packageJson = readJson(path.join(repoRoot, 'package.json'));
  console.log(
    JSON.stringify(
      {
        dependencyVersion: packageJson.dependencies?.['mcp-ssh-manager'],
        ...(meta ?? {}),
      },
      null,
      2,
    ),
  );
  process.exit(0);
}

let sourceRoot;
let cleanup;
let sourceLabel;

if (args.from) {
  sourceRoot = args.from;
  sourceLabel = 'local';
  if (!fs.existsSync(path.join(sourceRoot, 'ui', 'package.json'))) {
    throw new Error(`${sourceRoot} does not look like an mcp-ssh-manager checkout (missing ui/package.json).`);
  }
} else {
  const temporary = fs.mkdtempSync(path.join(os.tmpdir(), 'mcp-ssh-manager-sync-'));
  cleanup = () => fs.rmSync(temporary, { recursive: true, force: true });
  execFileSync(
    'git',
    ['clone', '--depth', '1', '--branch', args.tag, '--single-branch', repo, temporary],
    { stdio: 'inherit' },
  );
  sourceRoot = temporary;
  sourceLabel = 'github';
}

let commit;
try {
  commit = execFileSync('git', ['-C', sourceRoot, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
} catch {
  commit = 'unknown';
}
const version = readJson(path.join(sourceRoot, 'package.json')).version;
const tag = args.tag ?? `v${version}`;

// Stage first, then swap, so a failed copy never leaves a half-updated upstream.
const staging = path.join(upstreamDir, '.sync-staging');
copyTree(path.join(sourceRoot, 'ui'), path.join(staging, 'ui'));
if (fs.existsSync(path.join(sourceRoot, 'LICENSE'))) {
  fs.copyFileSync(path.join(sourceRoot, 'LICENSE'), path.join(staging, 'LICENSE'));
}
fs.mkdirSync(upstreamDir, { recursive: true });
fs.rmSync(targetUi, { recursive: true, force: true });
fs.renameSync(path.join(staging, 'ui'), targetUi);
if (fs.existsSync(path.join(staging, 'LICENSE'))) {
  fs.copyFileSync(path.join(staging, 'LICENSE'), path.join(upstreamDir, 'LICENSE'));
}
fs.rmSync(staging, { recursive: true, force: true });

const metadata = {
  repository: repo,
  tag,
  commit,
  version,
  syncedAt: new Date().toISOString(),
  source: sourceLabel,
};
fs.writeFileSync(path.join(upstreamDir, '.upstream.json'), `${JSON.stringify(metadata, null, 2)}\n`);

// Keep the engine dependency and vendored UI on the same upstream release.
const packageFile = path.join(repoRoot, 'package.json');
const packageJson = readJson(packageFile);
packageJson.dependencies ??= {};
packageJson.dependencies['mcp-ssh-manager'] = metadata.version;
fs.writeFileSync(packageFile, `${JSON.stringify(packageJson, null, 2)}\n`);

console.log(
  `[sync:upstream] vendored mcp-ssh-manager ${metadata.version} (${metadata.tag}, ${metadata.commit.slice(0, 7)}) into upstream/ui`,
);
console.log('[sync:upstream] package.json dependency mcp-ssh-manager set to', metadata.version);
console.log('[sync:upstream] if the UI manifest added or changed dependencies, run "npm install" before building.');

cleanup?.();

if (args.build) {
  execFileSync('npm', ['run', 'build'], { cwd: repoRoot, stdio: 'inherit' });
  execFileSync('npm', ['test'], { cwd: repoRoot, stdio: 'inherit' });
}
