---
name: free-browser
description: Open and drive a web page through the local free-browser wrapper around agent-browser. Use when the user asks to open, navigate, read or interact with a web page in a local browser session from Claude, Cursor, or another shell-capable agent.
---

# Drive a page with free-browser

`free-browser` wraps `agent-browser` and drives the user's **real Chrome** over
the DevTools Protocol, so pages behind a login work.

## Prerequisite

The CLI must exist at `~/.free-browser/bin/free-browser` (created by
`npm run free-browser:install`). You do **not** need to start Chrome yourself —
`open` starts it automatically if it is not already running.

## Instructions

1. Check the setup and whether Chrome is already up:

   ```bash
   ~/.free-browser/bin/free-browser status
   ```

2. Open the target URL, optionally passing a goal text:

   ```bash
   ~/.free-browser/bin/free-browser open "https://example.org" "Read the page"
   ```

3. For anything beyond opening a page, pass `agent-browser` commands through
   `raw` — it targets the same browser automatically:

   ```bash
   ~/.free-browser/bin/free-browser raw get text "#content"   # extract text
   ~/.free-browser/bin/free-browser raw snapshot -i           # elements + refs
   ~/.free-browser/bin/free-browser raw click @e1
   ~/.free-browser/bin/free-browser raw get url
   ```

   Run `agent-browser skills get core --full` for the complete command reference.

## Handling logins

Never try to type the user's credentials into the automated browser, and never
try to work around a provider's automation detection. Google and most SSO
providers block sign-in inside automated browsers on purpose.

If a page needs authentication, tell the user to sign in themselves, once:

```bash
~/.free-browser/bin/free-browser login              # opens accounts.google.com
~/.free-browser/bin/free-browser login <url>        # or any other login page
```

The session persists in `~/.free-browser/chrome-cdp`, so later runs are already
authenticated.

## Notes

- Default mode is `cdp` (the user's real Chrome, dedicated profile on port 9222).
- `FREE_BROWSER_MODE=profile` switches to an isolated Playwright Chromium with
  none of the user's sessions — use it when isolation matters more than login.
- `free-browser stop` shuts the managed Chrome down.
- A result of `chrome-error://chromewebdata/` means the page failed to load
  (DNS or network), not that the browser is broken — check the URL resolves.
