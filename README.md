# free-browser

A lightweight installer and wrapper around `agent-browser` so AI agents can open
and drive a local browser in a consistent way.

- Installs `agent-browser` globally (`npm install -g agent-browser`).
- Registers a stable CLI at `~/.free-browser/bin/free-browser`.
- Installs the `free-browser` skill into the harness agent of your choice
  (Claude, Free Code, Codex, Copilot, Cursor).

## 1. Install (one time)

npm is the only installation path — it works the same on macOS, Linux and
Windows:

```bash
cd apps/free-browser
npm run free-browser:install
```

The script is named `free-browser:install` and not `install` on purpose:
`install` is a reserved npm lifecycle name and would fire automatically on every
`npm install`. A name containing a colon is never a lifecycle hook.

### Put the CLI on your PATH

The installer creates `~/.free-browser/bin/free-browser` but cannot edit your
shell config for you, so a bare `free-browser` will not resolve until you add
that directory yourself. Note that `cd`-ing into the directory does **not** help
— shells do not search the current directory:

```bash
echo 'export PATH="$HOME/.free-browser/bin:$PATH"' >> ~/.bashrc   # or ~/.zshrc
source ~/.bashrc
```

The installer detects whether the directory is already on `PATH` and prints the
right line for your shell if it is not. Until then, call it by full path or with
`./free-browser` from inside the directory.

The installer asks which harness agent to install the skill for:

```text
  Select harness agent for skill install:

     1) Claude
     2) Free Code
     3) Codex
     4) Copilot
     5) Cursor

  Enter number [default: 1 – Claude]:
```

### Harness agents and their skills directories

| Key | Harness agent | Default skills dir |
|-----|---------------|--------------------|
| `claude` | Claude | `~/.claude/skills` |
| `free-code` | Free Code | `~/.free-code/skills` |
| `codex` | Codex | `~/.codex/skills` |
| `copilot` | Copilot | `~/.copilot/skills` |
| `cursor` | Cursor | `~/.cursor/skills` |

Only `~/.claude/skills` and `~/.cursor/skills` are firmly established
conventions. The other three are the obvious extrapolation but are not
guaranteed to be where your harness agent actually looks. **If your agent reads
skills from somewhere else, set `FREE_BROWSER_SKILLS_DIR`** — it overrides the
destination completely. The installer always prints the resolved destination
before it writes anything, so you can check it at a glance.

Non-interactive install (CI, scripts, containers):

```bash
FREE_BROWSER_AGENT=claude npm run free-browser:install
```

`FREE_BROWSER_AGENT` and stdin both work; piping a selection is fine too:

```bash
printf '2\n' | npm run free-browser:install     # picks Free Code
```

### Installer environment variables

| Variable | Default | Purpose |
|----------|---------|---------|
| `FREE_BROWSER_AGENT` | *(interactive prompt)* | Non-interactive harness agent: `claude`, `free-code`, `codex`, `copilot`, `cursor`. |
| `FREE_BROWSER_IDE` | — | Deprecated alias of `FREE_BROWSER_AGENT`, still honoured for back-compat. |
| `FREE_BROWSER_HOME` | `~/.free-browser` | Base dir for data + the generated CLI. |
| `FREE_BROWSER_SKILLS_DIR` | per-agent dir above | Escape hatch: overrides the destination skills dir entirely. |
| `FREE_BROWSER_SKIP_DEPS` | — | Set to `1` to skip `npm install -g agent-browser`. |
| `FREE_BROWSER_PROJECT` | current directory | Target project for `free-browser:install-skills`. |

### Runtime environment variables

| Variable | Default | Purpose |
|----------|---------|---------|
| `FREE_BROWSER_MODE` | `cdp` | `cdp` drives your real Chrome; `profile` uses Playwright's bundled Chromium. |
| `FREE_BROWSER_HOME` | `~/.free-browser` | Data + CLI home. |
| `FREE_BROWSER_CDP_PORT` | `9222` | DevTools port for the managed Chrome. |
| `FREE_BROWSER_CDP_URL` | *(unset)* | Attach to a Chrome **you** started. Disables auto-start. |
| `FREE_BROWSER_CHROME_DIR` | `$FREE_BROWSER_HOME/chrome-cdp` | `user-data-dir` of the managed Chrome. |
| `FREE_BROWSER_CHROME_BIN` | *(auto-detected)* | Explicit Chrome/Chromium binary path. |
| `FREE_BROWSER_PROFILE` | `$FREE_BROWSER_HOME/chrome-profile` | `profile` mode only: the bundled-Chromium profile. |

### npm scripts

| Script | What it does |
|--------|--------------|
| `npm run free-browser:install` | Full install: `agent-browser`, CLI launcher, skills for the selected agent. |
| `npm run free-browser:install-skills` | Copies skills into one project's `.claude/skills`. |
| `npm run free-browser:check` | `node --check` on every script. |
| `npm run free-browser:help` | CLI help. |
| `npm run free-browser:status` | CLI status. |

## 2. Quick test

```bash
~/.free-browser/bin/free-browser open "https://www.google.com" "Google"
```

That is all — free-browser starts Chrome for you if it is not already running.

## Why it drives *your* Chrome

By default free-browser runs in **`cdp` mode**: it launches your real Google
Chrome with `--remote-debugging-port` and attaches to it, instead of using the
Chromium that Playwright bundles.

The reason is sign-in. Google — and most SSO providers — deliberately refuse to
authenticate inside an automation-controlled browser, because that is how
account takeovers work. You cannot fix that by trying harder, and you should not
try to defeat the detection. Instead you log in **by hand, once**, in a real
Chrome, and automation reuses the session:

```bash
free-browser login                    # opens accounts.google.com; sign in yourself
free-browser open "https://mail.google.com"
```

The session lives in a dedicated profile (`~/.free-browser/chrome-cdp`), so the
login is a one-time step.

### Why a separate Chrome profile, not your everyday one

Two reasons, both load-bearing:

- Recent Chrome versions **ignore `--remote-debugging-port` on the default
  profile**, on purpose. A dedicated `user-data-dir` is the supported way.
- `--remote-debugging-port` gives *any* local process full control of that
  browser — it can read cookies and run JavaScript. Keeping it on its own
  profile means your everyday sessions are not exposed.

Run `free-browser stop` when you are done, and treat that profile as you would a
password manager: only sign into accounts you are willing to automate.

### Managing the browser

```bash
free-browser status     # mode, endpoint, whether Chrome is up, which binary
free-browser start      # launch it (idempotent — safe to run twice)
free-browser stop       # shut it down
```

### Attaching to a Chrome you started yourself

```bash
google-chrome --user-data-dir=/tmp/my-chrome --remote-debugging-port=9222 &
FREE_BROWSER_CDP_URL=http://127.0.0.1:9222 free-browser open https://example.org
```

With `FREE_BROWSER_CDP_URL` set, free-browser attaches but never auto-starts;
if nothing is listening it fails with a clear error rather than launching a
browser behind your back.

### Isolated mode (no access to your accounts)

When you *want* a throwaway browser with none of your sessions:

```bash
FREE_BROWSER_MODE=profile free-browser open https://example.org
```

This is the old behaviour: Playwright's bundled Chromium on a scratch profile.
Expect sign-in to be blocked on Google and similar sites.

## 3. Install skills into one project (optional)

Instead of the global per-agent directory, drop the skills into a single
project's `.claude/skills`:

```bash
FREE_BROWSER_PROJECT=/path/to/your/project npm run free-browser:install-skills
```

With no `FREE_BROWSER_PROJECT` it installs into the current directory. (Env var
rather than an argument because `npm run x -- arg` appends the argument after
the whole command string.)

## CLI cheat sheet

```bash
FREE=~/.free-browser/bin/free-browser

$FREE status                                      # mode, endpoint, Chrome state
$FREE login                                       # sign in by hand, once
$FREE open "https://www.google.com" "Google"      # auto-starts Chrome
$FREE raw get text "#main"                        # any agent-browser command
$FREE stop                                        # close the managed Chrome
```

`raw` targets the same browser as everything else. Pass `--cdp`, `--profile`,
`--auto-connect` or `--state` yourself and free-browser leaves your arguments
alone.

## Layout

```text
apps/free-browser/
├── bin/free-browser.mjs          # Node CLI (all platforms, npm `bin` target)
├── scripts/install.mjs           # cross-platform installer
├── scripts/install-skills.mjs    # per-project skill installer
├── package.json
├── skills/free-browser/SKILL.md
├── web-docs/index.html
└── README.md
```
