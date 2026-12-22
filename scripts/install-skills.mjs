#!/usr/bin/env node
//
// scripts/install-skills.mjs — copy free-browser skills into ONE project's
// .claude/skills directory (the per-project counterpart of the global install
// done by scripts/install.mjs). Pure Node builtins, no third-party deps.
//
// Run it with:
//   npm run free-browser:install-skills                       # current directory
//   FREE_BROWSER_PROJECT=/path/to/project npm run free-browser:install-skills
//
// The target is taken from an environment variable rather than a CLI argument
// because `npm run x -- /some/path` appends the argument after the *whole*
// command string, which is fragile; an env var is the reliable channel.
//
// Environment:
//   FREE_BROWSER_PROJECT      Project root to install into (default: cwd)
//   FREE_BROWSER_SKILLS_DIR   Override the destination dir outright, skipping
//                             the `<project>/.claude/skills` convention
//   FREE_BROWSER_HOME         Base dir for free-browser data (default: ~/.free-browser);
//                             only used for the "did you run the installer?" warning
//
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const APP_DIR = path.resolve(HERE, '..');
const SKILLS_SOURCE_DIR = path.join(APP_DIR, 'skills');
const FREE_BROWSER_HOME =
  process.env.FREE_BROWSER_HOME || path.join(os.homedir(), '.free-browser');

const PROJECT = path.resolve(process.env.FREE_BROWSER_PROJECT || process.cwd());

function die(message) {
  process.stderr.write(`${message}\n`);
  process.exit(1);
}

let stat;
try {
  stat = fs.statSync(PROJECT);
} catch {
  die(`ERROR: not a directory: ${PROJECT}`);
}
if (!stat.isDirectory()) {
  die(`ERROR: not a directory: ${PROJECT}`);
}

const DEST = process.env.FREE_BROWSER_SKILLS_DIR || path.join(PROJECT, '.claude', 'skills');

// Same warning the old install-skills.sh printed: the skill files are useless
// without the CLI they call, but this is not fatal — install order is up to you.
const cliPath = path.join(FREE_BROWSER_HOME, 'bin', 'free-browser');
if (!fs.existsSync(cliPath) && !fs.existsSync(`${cliPath}.cmd`)) {
  process.stderr.write(
    `WARN: ${cliPath} missing — run \`npm run free-browser:install\` first.\n`
  );
}

console.log('');
console.log('==> free-browser project skill install');
console.log(`    project : ${PROJECT}`);
console.log(`    dest    : ${DEST}`);
if (!process.env.FREE_BROWSER_SKILLS_DIR) {
  console.log('              (override with FREE_BROWSER_SKILLS_DIR)');
}
console.log('');

let entries = [];
try {
  entries = fs.readdirSync(SKILLS_SOURCE_DIR, { withFileTypes: true });
} catch {
  die(`ERROR: skills source dir not found: ${SKILLS_SOURCE_DIR}`);
}

fs.mkdirSync(DEST, { recursive: true });

let installed = 0;
for (const entry of entries) {
  if (!entry.isDirectory() && !entry.isSymbolicLink()) continue;
  const src = path.join(SKILLS_SOURCE_DIR, entry.name);
  if (!fs.existsSync(path.join(src, 'SKILL.md'))) continue;
  const dest = path.join(DEST, entry.name);
  fs.rmSync(dest, { recursive: true, force: true });
  fs.cpSync(src, dest, { recursive: true, dereference: true });
  console.log(`installed skill: ${entry.name} -> ${dest}`);
  installed += 1;
}

if (installed === 0) {
  die(`ERROR: no skills found in ${SKILLS_SOURCE_DIR}`);
}

console.log('');
console.log(`Done. Open your harness agent in ${PROJECT} and free-browser skill(s) will be available.`);
