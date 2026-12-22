#!/usr/bin/env node
//
// free-browser — CLI wrapper around agent-browser.
//
// DEFAULT MODE IS `cdp`: free-browser drives YOUR real Chrome over the DevTools
// Protocol instead of the Chromium that Playwright bundles. That matters
// because Google (and other providers) deliberately refuse sign-in inside an
// automation-controlled browser: it is an account-takeover defence. Attaching
// to a real Chrome that you logged into by hand sidesteps the problem without
// trying to defeat the detection.
//
// The CDP Chrome runs on its own user-data-dir, NOT your everyday profile:
//   - recent Chrome ignores --remote-debugging-port on the default profile
//   - --remote-debugging-port grants full browser control to any local process,
//     so pointing it at your daily profile would expose all of your sessions
// You log in once inside that dedicated profile (`free-browser login`) and it
// persists from then on.
//
// Set FREE_BROWSER_MODE=profile to get the old behaviour (Playwright's bundled
// Chromium on a throwaway profile) — still the right choice when you want an
// isolated browser with no access to your accounts.
//
// Commands:
//   status                                  Show mode, endpoint and Chrome state.
//   start                                   Launch the CDP Chrome (idempotent).
//   stop                                    Shut down the CDP Chrome.
//   login [url]                             Open a page for manual sign-in.
//   open <url> [goal]                       Open URL, auto-starting Chrome.
//   raw <agent-browser args...>             Pass through to agent-browser.
//   help                                    Show this help.
//
// Environment:
//   FREE_BROWSER_MODE         cdp (default) | profile
//   FREE_BROWSER_HOME         Base dir (default: ~/.free-browser)
//   FREE_BROWSER_CDP_PORT     DevTools port for the managed Chrome (default: 9222)
//   FREE_BROWSER_CDP_URL      Attach to an EXISTING endpoint; disables auto-start.
//   FREE_BROWSER_CHROME_DIR   user-data-dir for the CDP Chrome
//                             (default: $FREE_BROWSER_HOME/chrome-cdp)
//   FREE_BROWSER_CHROME_BIN   Explicit Chrome binary path
//   FREE_BROWSER_PROFILE      profile-mode Chromium profile
//                             (default: $FREE_BROWSER_HOME/chrome-profile)
//
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const IS_WINDOWS = process.platform === 'win32';

const FREE_BROWSER_HOME =
  process.env.FREE_BROWSER_HOME || path.join(os.homedir(), '.free-browser');
const FREE_BROWSER_PROFILE =
  process.env.FREE_BROWSER_PROFILE || path.join(FREE_BROWSER_HOME, 'chrome-profile');
const CHROME_DIR =
  process.env.FREE_BROWSER_CHROME_DIR || path.join(FREE_BROWSER_HOME, 'chrome-cdp');
const CDP_PORT = process.env.FREE_BROWSER_CDP_PORT || '9222';
// An explicit URL means "the user manages this browser" — we attach, never launch.
const EXTERNAL_CDP_URL = process.env.FREE_BROWSER_CDP_URL || '';
const MODE = process.env.FREE_BROWSER_MODE || 'cdp';
const PID_FILE = path.join(FREE_BROWSER_HOME, 'chrome-cdp.pid');

if (MODE !== 'cdp' && MODE !== 'profile') {
  process.stderr.write(`ERROR: unknown FREE_BROWSER_MODE '${MODE}'. Valid: cdp profile\n`);
  process.exit(1);
}

const cdpBase = EXTERNAL_CDP_URL || `http://127.0.0.1:${CDP_PORT}`;
// agent-browser's --cdp takes a port or a URL; pass the port for the managed
// browser so the two stay in sync even if the host form ever changes.
const cdpArg = EXTERNAL_CDP_URL || CDP_PORT;

// Mirrors the old bash wrapper's PATH munging: GUI apps and agents often do not
// inherit a login-shell PATH, and npm global bins commonly live under the
// Homebrew prefix on macOS. Harmless no-op on Linux/Windows.
function augmentedPath() {
  if (IS_WINDOWS) return process.env.PATH || process.env.Path || '';
  const extra = ['/opt/homebrew/bin', '/usr/local/bin'];
  return [...extra, process.env.PATH || ''].join(path.delimiter);
}

const RUN_PATH = augmentedPath();
const RUN_ENV = { ...process.env, PATH: RUN_PATH };

function onPath(names) {
  for (const dir of RUN_PATH.split(path.delimiter)) {
    if (!dir) continue;
    for (const name of names) {
      const candidate = path.join(dir, name);
      try {
        if (fs.statSync(candidate).isFile()) return candidate;
      } catch {
        /* not here, keep looking */
      }
    }
  }
  return null;
}

function whichAgentBrowser() {
  return onPath(
    IS_WINDOWS
      ? ['agent-browser.cmd', 'agent-browser.exe', 'agent-browser.bat', 'agent-browser']
      : ['agent-browser']
  );
}

function requireAgentBrowser() {
  const found = whichAgentBrowser();
  if (!found) {
    process.stderr.write('agent-browser not found on PATH.\n');
    process.stderr.write('Install it with: npm install -g agent-browser\n');
    process.exit(1);
  }
  return found;
}

// ── Locating a real Chrome ───────────────────────────────────────────────────
// Deliberately Chrome/Chromium only: the point of cdp mode is to reuse the
// browser you actually log into.
function resolveChrome() {
  if (process.env.FREE_BROWSER_CHROME_BIN) {
    const explicit = process.env.FREE_BROWSER_CHROME_BIN;
    if (!fs.existsSync(explicit)) {
      process.stderr.write(`ERROR: FREE_BROWSER_CHROME_BIN does not exist: ${explicit}\n`);
      process.exit(1);
    }
    return explicit;
  }

  if (process.platform === 'darwin') {
    const apps = [
      '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
      '/Applications/Chromium.app/Contents/MacOS/Chromium',
    ];
    for (const app of apps) if (fs.existsSync(app)) return app;
  }

  if (IS_WINDOWS) {
    const bases = [
      process.env['PROGRAMFILES'],
      process.env['PROGRAMFILES(X86)'],
      process.env['LOCALAPPDATA'],
    ].filter(Boolean);
    for (const base of bases) {
      const candidate = path.join(base, 'Google', 'Chrome', 'Application', 'chrome.exe');
      if (fs.existsSync(candidate)) return candidate;
    }
    return onPath(['chrome.exe']);
  }

  return onPath([
    'google-chrome',
    'google-chrome-stable',
    'chromium',
    'chromium-browser',
  ]);
}

// ── CDP endpoint probing ─────────────────────────────────────────────────────
async function cdpVersion(timeoutMs = 1000) {
  try {
    const res = await fetch(`${cdpBase}/json/version`, {
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!res.ok) return null;
    return await res.json();
  } catch {
    return null;
  }
}

async function ensureChrome({ quiet = false } = {}) {
  const already = await cdpVersion();
  if (already) return already;

  if (EXTERNAL_CDP_URL) {
    process.stderr.write(
      `ERROR: nothing listening at ${cdpBase} (from FREE_BROWSER_CDP_URL).\n` +
        'free-browser does not auto-start a browser you manage yourself.\n' +
        'Start it, or unset FREE_BROWSER_CDP_URL to use the managed Chrome.\n'
    );
    process.exit(1);
  }

  const chrome = resolveChrome();
  if (!chrome) {
    process.stderr.write(
      'ERROR: no Chrome/Chromium found.\n' +
        'Install Google Chrome, or point FREE_BROWSER_CHROME_BIN at the binary.\n'
    );
    process.exit(1);
  }

  if (!quiet) console.log(`==> starting Chrome on ${cdpBase}`);
  fs.mkdirSync(CHROME_DIR, { recursive: true });
  fs.mkdirSync(FREE_BROWSER_HOME, { recursive: true });

  const child = spawn(
    chrome,
    [
      `--user-data-dir=${CHROME_DIR}`,
      `--remote-debugging-port=${CDP_PORT}`,
      '--no-first-run',
      '--no-default-browser-check',
      'about:blank',
    ],
    { detached: true, stdio: 'ignore', env: RUN_ENV }
  );
  child.unref();
  fs.writeFileSync(PID_FILE, `${child.pid}\n`, 'utf8');

  // Chrome needs a moment to bind the port; poll rather than guess a sleep.
  const deadline = Date.now() + 20000;
  while (Date.now() < deadline) {
    const info = await cdpVersion(500);
    if (info) {
      if (!quiet) console.log(`    ${info.Browser}  (profile: ${CHROME_DIR})`);
      return info;
    }
    await new Promise((r) => setTimeout(r, 250));
  }

  process.stderr.write(
    `ERROR: Chrome did not expose ${cdpBase} within 20s.\n` +
      'If a Chrome is already running on your normal profile, recent versions\n' +
      'refuse --remote-debugging-port there; this managed profile should be\n' +
      'unaffected, so check for a port clash on ' + CDP_PORT + '.\n'
  );
  process.exit(1);
}

// Run agent-browser and exit with its status. `exec` has no Node equivalent, so
// we spawn synchronously with inherited stdio and forward the exit code.
function runAgentBrowser(bin, args) {
  const res = spawnSync(bin, args, {
    stdio: 'inherit',
    env: RUN_ENV,
    // Needed on Windows so a .cmd shim can be launched at all.
    shell: IS_WINDOWS,
  });
  if (res.error) {
    process.stderr.write(`failed to run agent-browser: ${res.error.message}\n`);
    process.exit(1);
  }
  process.exit(res.status === null ? 1 : res.status);
}

// Prefix the args that select the browser, in whichever mode we are in.
async function browserArgs() {
  if (MODE === 'profile') {
    fs.mkdirSync(FREE_BROWSER_PROFILE, { recursive: true });
    return ['--profile', FREE_BROWSER_PROFILE, '--headed'];
  }
  await ensureChrome();
  return ['--cdp', String(cdpArg)];
}

const HELP = `free-browser — CLI wrapper around agent-browser.

Drives your real Chrome over CDP by default, so sites that block sign-in in
automated browsers (Google, most SSO) work: you log in once, by hand.

Commands:
  status                                  Show mode, endpoint and Chrome state.
  start                                   Launch the CDP Chrome (idempotent).
  stop                                    Shut down the CDP Chrome.
  login [url]                             Open a page for manual sign-in.
  open <url> [goal]                       Open URL, auto-starting Chrome.
  raw <agent-browser args...>             Pass through to agent-browser.
  help                                    Show this help.

Environment:
  FREE_BROWSER_MODE         cdp (default) | profile
  FREE_BROWSER_HOME         Base dir (default: ~/.free-browser)
  FREE_BROWSER_CDP_PORT     DevTools port (default: 9222)
  FREE_BROWSER_CDP_URL      Attach to an existing endpoint; disables auto-start.
  FREE_BROWSER_CHROME_DIR   user-data-dir for the CDP Chrome
  FREE_BROWSER_CHROME_BIN   Explicit Chrome binary path
  FREE_BROWSER_PROFILE      profile-mode Chromium profile

Security: --remote-debugging-port lets any local process drive that Chrome and
read its cookies. It runs on a dedicated profile for that reason — keep your
everyday browsing out of it, and \`free-browser stop\` when you are done.
`;

const argv = process.argv.slice(2);
const cmd = argv.length > 0 ? argv[0] : 'help';
const rest = argv.slice(1);

switch (cmd) {
  case 'status': {
    const bin = requireAgentBrowser();
    console.log(`agent-browser: ${bin}`);
    console.log(`mode: ${MODE}`);
    if (MODE === 'profile') {
      console.log(`profile: ${FREE_BROWSER_PROFILE}  (Playwright's bundled Chromium)`);
      break;
    }
    console.log(`endpoint: ${cdpBase}${EXTERNAL_CDP_URL ? '  (external, no auto-start)' : ''}`);
    console.log(`chrome dir: ${CHROME_DIR}`);
    const info = await cdpVersion();
    if (info) {
      console.log(`chrome: running — ${info.Browser}`);
    } else {
      const chrome = resolveChrome();
      console.log('chrome: not running');
      console.log(`binary: ${chrome || 'NOT FOUND — set FREE_BROWSER_CHROME_BIN'}`);
    }
    break;
  }

  case 'start': {
    requireAgentBrowser();
    const info = await ensureChrome();
    console.log(`==> ready: ${info.Browser} on ${cdpBase}`);
    console.log(`    profile: ${CHROME_DIR}`);
    break;
  }

  case 'stop': {
    let pid = null;
    try {
      pid = Number(fs.readFileSync(PID_FILE, 'utf8').trim());
    } catch {
      /* no pid file */
    }
    if (!pid) {
      console.log('no managed Chrome recorded (nothing to stop).');
      break;
    }
    try {
      process.kill(pid, 'SIGTERM');
      console.log(`==> stopped Chrome (pid ${pid})`);
    } catch (err) {
      console.log(`Chrome (pid ${pid}) was not running: ${err.code || err.message}`);
    }
    fs.rmSync(PID_FILE, { force: true });
    break;
  }

  case 'login': {
    const bin = requireAgentBrowser();
    if (MODE === 'profile') {
      process.stderr.write(
        'ERROR: `login` needs cdp mode — profile mode runs an automated browser,\n' +
          'which Google and most SSO providers refuse to sign in to.\n'
      );
      process.exit(1);
    }
    const url = rest[0] || 'https://accounts.google.com/';
    await ensureChrome();
    console.log('');
    console.log('Sign in by hand in the Chrome window that just opened.');
    console.log(`Session persists in ${CHROME_DIR}, so this is a one-time step.`);
    console.log('');
    runAgentBrowser(bin, ['--cdp', String(cdpArg), 'open', url]);
    break;
  }

  case 'open': {
    const bin = requireAgentBrowser();
    const url = rest[0];
    if (!url) {
      process.stderr.write('usage: free-browser open <url> [goal]\n');
      process.exit(1);
    }
    const goal = rest[1] || '';
    const args = [...(await browserArgs()), 'open', url];
    if (goal) args.push(goal);
    runAgentBrowser(bin, args);
    break;
  }

  case 'raw': {
    const bin = requireAgentBrowser();
    if (rest.length === 0) {
      process.stderr.write('usage: free-browser raw <agent-browser args...>\n');
      process.exit(1);
    }
    // Honour an explicit browser selector from the caller; otherwise point raw
    // at the same browser every other command uses.
    const selfSelected = rest.some((a) =>
      ['--cdp', '--profile', '--auto-connect', '--state'].includes(a)
    );
    const args = selfSelected ? rest : [...(await browserArgs()), ...rest];
    runAgentBrowser(bin, args);
    break;
  }

  case 'help':
  case '-h':
  case '--help':
    process.stdout.write(HELP);
    break;

  default:
    process.stderr.write(`unknown command: ${cmd} (try: free-browser help)\n`);
    process.exit(1);
}
