#!/usr/bin/env node
//
// scripts/install.mjs — cross-platform (macOS / Linux / Windows) installer for
// free-browser. Pure Node builtins, no third-party dependencies.
//
// Run it with:
//   npm run free-browser:install
//
// NOTE ON THE SCRIPT NAME: it is deliberately `free-browser:install`, not
// `install`. `install` is a reserved npm lifecycle script — npm fires it
// automatically as part of every `npm install`, which would make a plain
// `npm install` silently run this whole installer (and recurse into the
// `npm install -g agent-browser` below). A namespaced name containing a colon
// is never a lifecycle hook, so it only ever runs when explicitly asked for via
// `npm run free-browser:install`.
//
// Environment:
//   FREE_BROWSER_AGENT        Non-interactive harness agent choice:
//                             claude | free-code | codex | copilot | cursor
//   FREE_BROWSER_IDE          Deprecated alias of FREE_BROWSER_AGENT (back-compat)
//   FREE_BROWSER_HOME         Base dir for free-browser data (default: ~/.free-browser)
//   FREE_BROWSER_SKILLS_DIR   Override the destination skills dir (escape hatch:
//                             use this whenever your harness agent keeps its
//                             skills somewhere other than the default below)
//   FREE_BROWSER_SKIP_DEPS    Set to 1 to skip `npm install -g agent-browser`
//
import { spawnSync } from 'node:child_process';
import { once } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline/promises';
import { fileURLToPath } from 'node:url';

const IS_WINDOWS = process.platform === 'win32';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const APP_DIR = path.resolve(HERE, '..');
const SKILLS_SOURCE_DIR = path.join(APP_DIR, 'skills');
const FREE_BROWSER_HOME =
  process.env.FREE_BROWSER_HOME || path.join(os.homedir(), '.free-browser');
const SKIP_DEPS = process.env.FREE_BROWSER_SKIP_DEPS === '1';

// ── Harness agent table ──────────────────────────────────────────────────────
// `dir` is the per-agent home directory under $HOME. Only ~/.claude/skills and
// ~/.cursor/skills are well-established conventions; the other three are the
// obvious extrapolation but are not guaranteed. FREE_BROWSER_SKILLS_DIR is the
// escape hatch, and the resolved destination is always printed before writing.
const AGENTS = [
  { key: 'claude', name: 'Claude', dir: '.claude' },
  { key: 'free-code', name: 'Free Code', dir: '.free-code' },
  { key: 'codex', name: 'Codex', dir: '.codex' },
  { key: 'copilot', name: 'Copilot', dir: '.copilot' },
  { key: 'cursor', name: 'Cursor', dir: '.cursor' },
];

const AGENT_KEYS = AGENTS.map((a) => a.key).join(' ');
const skillsDirFor = (agent) => path.join(os.homedir(), agent.dir, 'skills');

function die(message) {
  process.stderr.write(`${message}\n`);
  process.exit(1);
}

// ── Harness agent picker ─────────────────────────────────────────────────────
// The old install.sh read from /dev/tty, which does not exist on Windows and
// breaks under any kind of redirection. readline over process.stdin is the
// portable equivalent and works for both a real terminal and a piped stdin
// (`printf '2\n' | npm run free-browser:install`). We only bail out when stdin
// is genuinely not readable, or when it ends without ever giving us a line.
const EOF = Symbol('eof');

async function pickAgent() {
  if (!process.stdin.readable) {
    die(
      'ERROR: no readable stdin available.\n' +
        `Set FREE_BROWSER_AGENT to one of: ${AGENT_KEYS}`
    );
  }

  console.log('');
  console.log('  Select harness agent for skill install:');
  console.log('');
  AGENTS.forEach((agent, i) => {
    console.log(`    ${String(i + 1).padStart(2, ' ')}) ${agent.name}`);
  });
  console.log('');

  const rl = readline.createInterface({
    input: process.stdin,
    output: process.stdout,
    terminal: process.stdin.isTTY === true,
  });

  let answer;
  try {
    // rl.question() never settles if the stream ends first, so race it against
    // 'close' to turn "stdin ran out" into an actionable error instead of a hang.
    answer = await Promise.race([rl.question('  Enter number [default: 1 – Claude]: '), once(rl, 'close').then(() => EOF)]);
  } finally {
    rl.close();
    process.stdin.pause();
  }

  if (answer === EOF) {
    console.log('');
    die(
      'ERROR: stdin closed before a harness agent was selected.\n' +
        `Set FREE_BROWSER_AGENT to one of: ${AGENT_KEYS}`
    );
  }

  const choice = String(answer).trim() || '1';
  if (!/^[0-9]+$/.test(choice) || Number(choice) < 1 || Number(choice) > AGENTS.length) {
    die(`ERROR: invalid selection '${choice}'`);
  }
  return Number(choice) - 1;
}

// ── Resolve the harness agent ────────────────────────────────────────────────
// FREE_BROWSER_AGENT is the current name; FREE_BROWSER_IDE is still honoured so
// existing scripts and CI jobs keep working.
const agentFromEnv = process.env.FREE_BROWSER_AGENT || process.env.FREE_BROWSER_IDE || '';
const agentEnvName = process.env.FREE_BROWSER_AGENT ? 'FREE_BROWSER_AGENT' : 'FREE_BROWSER_IDE';

let agentIndex;
if (agentFromEnv) {
  agentIndex = AGENTS.findIndex((agent) => agent.key === agentFromEnv);
  if (agentIndex === -1) {
    die(`ERROR: unknown harness agent '${agentFromEnv}'. Valid: ${AGENT_KEYS}`);
  }
  console.log(`  agent: ${agentFromEnv} (from ${agentEnvName})`);
} else {
  agentIndex = await pickAgent();
}

const selectedAgent = AGENTS[agentIndex];
const SKILLS_DIR = process.env.FREE_BROWSER_SKILLS_DIR || skillsDirFor(selectedAgent);

console.log('');
console.log('==> free-browser install');
console.log(`    app dir : ${APP_DIR}`);
console.log(`    agent   : ${selectedAgent.key} (${selectedAgent.name})`);
console.log(`    skills  : ${SKILLS_DIR}`);
if (!process.env.FREE_BROWSER_SKILLS_DIR) {
  console.log('              (override with FREE_BROWSER_SKILLS_DIR)');
}
console.log(`    home    : ${FREE_BROWSER_HOME}`);
console.log(`    platform: ${process.platform} (${process.arch})`);

// ── node / npm ───────────────────────────────────────────────────────────────
// Node is obviously present (it is running this file). npm is spawned by name,
// which on Windows must be `npm.cmd` — `npm` alone is not an executable there.
const NPM_BIN = IS_WINDOWS ? 'npm.cmd' : 'npm';

function npm(args) {
  return spawnSync(NPM_BIN, args, {
    stdio: 'inherit',
    // `shell: true` on Windows lets the .cmd shim be resolved via PATHEXT.
    shell: IS_WINDOWS,
  });
}

const npmVersion = spawnSync(NPM_BIN, ['--version'], { encoding: 'utf8', shell: IS_WINDOWS });
if (npmVersion.error || npmVersion.status !== 0) {
  die('ERROR: npm not found on PATH. Install npm and retry.');
}
console.log(`==> using ${process.version} / ${npmVersion.stdout.trim()}`);

// ── Install agent-browser ────────────────────────────────────────────────────
console.log('');
if (SKIP_DEPS) {
  console.log('==> skipping global agent-browser install (FREE_BROWSER_SKIP_DEPS=1)');
} else {
  console.log('==> installing agent-browser globally');
  const res = npm(['install', '-g', 'agent-browser']);
  if (res.status !== 0) {
    die('ERROR: `npm install -g agent-browser` failed.');
  }
}

// ── Register a stable CLI entry point ────────────────────────────────────────
// The old install.sh used `ln -sf`. That is not portable: on Windows, creating a
// symlink requires either Administrator rights or Developer Mode, so it fails
// for most users. Instead we write tiny launcher scripts that exec `node` on the
// .mjs wrapper — exactly the shape npm's own cmd-shim produces for `bin` entries.
//
// This is intentionally the same mechanism, done by hand, because free-browser
// is normally used from a checkout rather than installed from the registry. If
// you DO install the package (`npm install -g .`), package.json's `bin` field
// gives you a `free-browser` on PATH with npm generating the .cmd/.ps1 shims
// for you, and this launcher is simply a second, checkout-local entry point.
const BIN_DIR = path.join(FREE_BROWSER_HOME, 'bin');
const CLI_TARGET = path.join(APP_DIR, 'bin', 'free-browser.mjs');

fs.mkdirSync(BIN_DIR, { recursive: true });

const posixLauncher = path.join(BIN_DIR, 'free-browser');
fs.writeFileSync(
  posixLauncher,
  `#!/bin/sh\n` +
    `# Generated by free-browser scripts/install.mjs — do not edit.\n` +
    `exec node "${CLI_TARGET}" "$@"\n`,
  'utf8'
);
fs.chmodSync(posixLauncher, 0o755);

if (IS_WINDOWS) {
  // cmd.exe cannot run the /bin/sh launcher above; give it a native .cmd. The
  // POSIX one is still written so Git Bash / WSL users get a working command.
  fs.writeFileSync(
    path.join(BIN_DIR, 'free-browser.cmd'),
    `@ECHO off\r\n` +
      `REM Generated by free-browser scripts/install.mjs -- do not edit.\r\n` +
      `node "${CLI_TARGET}" %*\r\n`,
    'utf8'
  );
  // And a PowerShell launcher, matching npm's cmd-shim trio.
  fs.writeFileSync(
    path.join(BIN_DIR, 'free-browser.ps1'),
    `# Generated by free-browser scripts/install.mjs - do not edit.\r\n` +
      `& node "${CLI_TARGET}" $args\r\n` +
      `exit $LASTEXITCODE\r\n`,
    'utf8'
  );
}

fs.writeFileSync(path.join(FREE_BROWSER_HOME, 'app-dir'), `${APP_DIR}\n`, 'utf8');
console.log(`    CLI: ${IS_WINDOWS ? path.join(BIN_DIR, 'free-browser.cmd') : posixLauncher}`);

// ── Install skills ───────────────────────────────────────────────────────────
console.log('');
console.log(`==> installing skills → ${SKILLS_DIR}`);
fs.mkdirSync(SKILLS_DIR, { recursive: true });

let entries = [];
try {
  entries = fs.readdirSync(SKILLS_SOURCE_DIR, { withFileTypes: true });
} catch {
  die(`ERROR: skills source dir not found: ${SKILLS_SOURCE_DIR}`);
}

for (const entry of entries) {
  if (!entry.isDirectory() && !entry.isSymbolicLink()) continue;
  const src = path.join(SKILLS_SOURCE_DIR, entry.name);
  // Only directories that actually look like a skill.
  if (!fs.existsSync(path.join(src, 'SKILL.md'))) continue;
  const dest = path.join(SKILLS_DIR, entry.name);
  fs.rmSync(dest, { recursive: true, force: true });
  // `dereference: true` is the equivalent of `cp -rL`.
  fs.cpSync(src, dest, { recursive: true, dereference: true });
  console.log(`    -> ${entry.name}  (${dest})`);
}

// ── Install marker ───────────────────────────────────────────────────────────
console.log('');
console.log('==> registering free-browser install marker');
// `ide` is the historical marker filename and is kept for back-compat; `agent`
// is the same value under the current terminology.
fs.writeFileSync(path.join(FREE_BROWSER_HOME, 'ide'), `${selectedAgent.key}\n`, 'utf8');
fs.writeFileSync(path.join(FREE_BROWSER_HOME, 'agent'), `${selectedAgent.key}\n`, 'utf8');
// Equivalent of `date -u +"%Y-%m-%dT%H:%M:%SZ"` — second precision, UTC.
const installedAt = `${new Date().toISOString().split('.')[0]}Z`;
fs.writeFileSync(path.join(FREE_BROWSER_HOME, 'installed-at'), `${installedAt}\n`, 'utf8');

console.log('');
console.log('==> done.');
console.log(`    free-browser installed for ${selectedAgent.key}.`);

// ── PATH check ───────────────────────────────────────────────────────────────
// The launcher is useless as a bare `free-browser` command unless BIN_DIR is on
// PATH, and shells do not search the current directory — so being *inside*
// BIN_DIR does not help either. Say so explicitly rather than let the user hit
// "command not found".
const pathEntries = (process.env.PATH || '').split(path.delimiter).filter(Boolean);
const onPath = pathEntries.some((entry) => path.resolve(entry) === path.resolve(BIN_DIR));

if (!onPath) {
  console.log('');
  console.log(`==> NOTE: ${BIN_DIR} is not on your PATH.`);
  console.log('    Add it so you can run `free-browser` from anywhere:');
  console.log('');
  if (IS_WINDOWS) {
    console.log(`      setx PATH "${BIN_DIR};%PATH%"`);
  } else {
    const shell = path.basename(process.env.SHELL || 'bash');
    const rc = shell === 'zsh' ? '~/.zshrc' : '~/.bashrc';
    console.log(`      echo 'export PATH="${BIN_DIR}:$PATH"' >> ${rc}`);
    console.log(`      source ${rc}`);
  }
  console.log('');
  console.log('    Until then, call it by full path (a bare `free-browser` will');
  console.log('    not resolve, not even from inside that directory).');
}

console.log('');
console.log('Quick test:');
const cli = IS_WINDOWS ? path.join(BIN_DIR, 'free-browser.cmd') : posixLauncher;
console.log(`    "${cli}" status`);
console.log(`    "${cli}" login          # sign in by hand, once`);
console.log(`    "${cli}" open "https://example.org"`);
