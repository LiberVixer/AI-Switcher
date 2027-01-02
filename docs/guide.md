# AI Switcher User Guide

[← Project overview](../README.md)

AI Switcher is a Linux desktop app for managing personal Codex and Claude accounts and monitoring Google Antigravity quota. It forks [Lampese/Codex Switcher](https://github.com/Lampese/codex-switcher) and retains its MIT license.

## Linux

- Switch Codex accounts from the main window or the native tray. View quota, usage, reset credits and scheduled warm-ups.
- On supported ChatGPT for Linux installs, reopen ChatGPT after switching and optionally continue interrupted Codex conversations.
- Use Claude Code account management and Antigravity quota monitoring where the corresponding clients are available.
- Select an interface language in Settings. Desktop menus and the local sign-in callback page are also translated.

### Install

Download the x86-64 `.deb` from [AI Switcher releases](https://github.com/LiberVixer/AI-Switcher/releases) and install it on Linux Mint, Ubuntu or another compatible Debian-based distribution. The launcher appears as **AI Switcher**.

Starting with 0.4.9, the desktop app checks this repository's latest stable release every 24 hours while running, including in the tray. It checks at startup if due. A newer package downloads automatically. Choose **Update**, authorize the installation in the system dialog, then select **Restart**. In **Settings → About**, you can check manually or turn off daily checks.

From 0.4.10, a failed check keeps the last known release. AI Switcher retries after 5, 10, 20 and 40 minutes, then hourly, and on network reconnection. Removing a saved Codex account leaves its current session untouched. No other card becomes active until a switch is confirmed.

The Linux fork uses the existing Codex Switcher account store in `~/.codex-switcher`. Exit the previous switcher before launching AI Switcher so the two apps do not operate on the same active account at the same time. Keep that directory private.

### Build from source

The build requires Node.js 22 or newer, pnpm and a current stable Rust toolchain. On Linux Mint or Ubuntu, use the following commands to install the dependencies and build the package.

```sh
sudo apt install build-essential pkg-config libwebkit2gtk-4.1-dev libayatana-appindicator3-dev librsvg2-dev patchelf
git clone https://github.com/LiberVixer/AI-Switcher.git
cd AI-Switcher
pnpm install --frozen-lockfile
bash scripts/build-linux-deb.sh
```

The installer is in `src-tauri/target/release/bundle/deb/`. Run `pnpm tauri dev` for development.

### Run the Dashboard in a Browser

Run `pnpm lan` and open [the local dashboard](http://127.0.0.1:3210).
By default, `ai-switcher-web` listens only on `127.0.0.1:3210`. Local clients
can manage accounts and processes without signing in unless you set a token.
Set one on shared machines.

| Environment variable | Purpose |
| --- | --- |
| `CODEX_SWITCHER_WEB_HOST` | Bind address, default `127.0.0.1` |
| `CODEX_SWITCHER_WEB_PORT` | HTTP port, default `3210` |
| `CODEX_SWITCHER_WEB_TOKEN` | Shared [Bearer token](https://www.rfc-editor.org/rfc/rfc6750.html#section-2.1), required for every non-loopback bind |

For remote access, generate a long random token in a password manager
(for example, 64 random hex digits). Set it on the server even when
forwarding a loopback port. In Bash or Zsh, enter it at a hidden prompt
to keep it out of shell history.

```bash
(
  printf 'Enter dashboard token '
  read -rs CODEX_SWITCHER_WEB_TOKEN
  echo
  export CODEX_SWITCHER_WEB_TOKEN
  pnpm lan
)
```

**Use an encrypted tunnel or a TLS-terminating proxy.** The server itself
speaks plain HTTP. Keep its port off untrusted networks. For example,
keep the default bind address and run
`ssh -N -L 127.0.0.1:3210:127.0.0.1:3210 user@server` on your client.
A reverse proxy must preserve the original `Host` (including any non-default
port) and forward `Authorization` without logging it.

Enter the token on the unlock screen. Switcher keeps it in page memory.
Choose **Menu → Lock dashboard** or reload the tab to clear it. Restart
the server with a new token to revoke the old one.

API clients must send JSON with `Content-Type: application/json` to
`POST /api/invoke/{command}`. When configured, send the token in
`Authorization: Bearer <token>`, never in the URL. Use `GET /api/session` to
check access. `GET /api/health` remains public and returns only a liveness
check. Requests are limited to 2 MiB. The browser splits encrypted backups
up to 8 MiB into smaller requests, with one active upload at a time.

### OAuth in Docker or over SSH

The OAuth callback normally listens on `127.0.0.1`. Switcher tries 1455,
then 1457. If both fail, check the two reported OS errors.

In a container, set `CODEX_SWITCHER_OAUTH_HOST=0.0.0.0` and publish
`-p 127.0.0.1:1455:1455 -p 127.0.0.1:1457:1457`. The browser returns to
its own loopback address. If the browser runs on another machine, also
forward both ports over SSH with `-L 1455:127.0.0.1:1455 -L 1457:127.0.0.1:1457`.
Keep the port numbers unchanged. The dashboard has its own separate bind
address and token. Finish the login within five minutes or request a new link.

### Import one or more Codex accounts

Choose **Account → Add Account → Import File → Browse** on the desktop or
the Web. Select one or more Codex `auth.json` files. With a single file you
can supply a name. If that name is taken, Switcher offers **Replace login**
only when both the ChatGPT user and workspace match. Confirmation expires
after five minutes. The existing ID, name and visibility settings stay intact.

A batch uses the names derived from the files. It skips duplicate names,
continues past invalid files and reports which files failed. Importing a
batch leaves the current Codex login unchanged.

### Portable encrypted backups

Use **Account → Export Full Encrypted File** to create a v2 backup. Choose
a unique passphrase, confirm it and store it separately. You need the same
passphrase, including any leading or trailing spaces, to import the file on
another device. Switcher does not save the passphrase. On the Web, the server
performs encryption and decryption, so use an encrypted connection.

**Import Full Encrypted File** also accepts older v1 files with the passphrase
left blank. Re-export legacy backups as v2. Import skips duplicate names
and IDs and keeps the current login. A wrong passphrase or damaged file
leaves the account list untouched.

## Recovering the Codex account list

The desktop app and `ai-switcher-web` coordinate writes when they share the same
home directory. Before replacing a changed account list, Switcher keeps the
previous valid copy in `~/.codex-switcher/accounts.json.bak`. The first save
has no previous version to keep.

If Switcher cannot parse `accounts.json`, choose **Recover accounts** to
review the source and number of accounts, then **Confirm restore**. Without
a backup, Switcher can still offer a complete JSON object followed by stray
bytes from an older write. It cannot reconstruct a truncated account. If
neither source is usable, keep the original, close both Switcher clients,
and restore a known good copy on the machine running Switcher.

Recovery saves the damaged file as `accounts.json.corrupt-<id>` and leaves
the current Codex login alone. You may need to sign in again. These local
copies contain credentials and may include recently removed accounts. Keep
them private and never attach them to an issue.

## Interface language

The ten languages match [YouTube Harvester](https://github.com/LiberVixer/YouTubeHarvester): English, Russian, Ukrainian, Belarusian, French, Spanish, Hindi, Simplified Chinese, Japanese and Arabic. **Settings → Language** applies immediately and remembers your choice. New installations follow the system language by default. The browser dashboard remembers its own choice.
Changing language keeps the device’s date, number and time zone settings.
**Time format** is independent of the interface language. Quota resets and
credit expiry times can follow the system clock or use 12- or 24-hour time.

## Usage and Reset Credits

AI Switcher displays usage and reset information for each account.

- **Rate limits** – the account card shows the current 5-hour and weekly limit
  windows, remaining percentage, reset timing, credit balance, and subscription
  expiry when available.
- **Usage Stats** – ChatGPT OAuth accounts can expand the **Usage
  Stats** panel to view stats such as lifetime tokens,
  today, last 7 days, last 30 days, streaks, longest task, token activity,
  reasoning/activity insights, and most-used integrations. The active account
  opens this panel by default; other accounts keep it collapsed until needed.
- **Manual reset credits** – OAuth accounts with available reset credits show a
  compact badge next to the plan badge. It includes the available count and the
  closest expiry date, hides zero-count results, and turns amber within 10 days
  or red within 3 days of expiry.

### Optional automatic resets

Open the reset badge (or **Auto-reset off**) on a saved ChatGPT account.
**Use resets in the last minute before expiry** is off by default for every
account. Enabling it authorizes Switcher to spend that account's eligible
manual reset credits even if you have quota left. It does not activate when
you run out of quota. Switch it off in the same menu at any time.

Keep the desktop app or Web server running with an accurate clock. Switcher
rechecks each known expiration during its final minute. It skips credits
without a confirmed ID, eligible status or expiration. The menu shows the
last result for 24 hours. A timeout after submission leaves the result
unconfirmed. Switcher will not submit the same credit again. Check your
account before taking further action. If you change users or workspaces,
review the setting and opt in again.

## Claude Accounts (Beta)

Use the **Claude** tab to switch Claude Code accounts, view their limits and schedule warm-ups. An account signed in to Claude Code on this computer appears automatically. To save another account, sign in with `claude` and `/login` in a terminal, then use **Account → + Add Account → Current Session**.

**Import File** reads a Claude Code credentials file. It renews the sign-in, so another computer using that file may have to sign in again. Keep the file private.

Select **Switch** on an account card to switch the Claude Code sign-in. Existing Claude Code terminal processes stay open.

### Limits

- Each card shows the plan, the 5-hour and weekly limits and when they reset. While
  the Claude tab is open, they are read about every five minutes and when a 5-hour
  window resets, and less often after a failed attempt.
- The text next to the tray icon includes the active Claude account. With a Codex and a Claude account in use, it shows the 5-hour limit of each,
  for example `GPT 88% · CLD 96%`. Settings lets you choose other limits, and the apps
  that are shown or only the one whose tab is selected.
- Claude does not let the app read the limits of some accounts. Their card says so.
  Switching to them works all the same.

### Warm-up

- **Manual** and **Auto** (after each 5-hour window) work for one account or for all.
- **Timed** warms up all saved Claude accounts at the times you set.

A warm-up sends one short message with the account's own sign-in, which counts
towards its limits. An account is skipped when its latest reading shows an open
window or a used-up week, or when its limits cannot be read.

### Codex only, for now

Usage stats, reset credits, switching on its own when the quota runs out, and
continuing interrupted chats are not available for Claude accounts.

## Antigravity (Beta)

The **Antigravity** tab lists saved desktop profiles on Linux. **Add account**
opens Antigravity for a new sign-in. After signing in, use **Save current account**
to name and save the profile. Save the current account before leaving an unsaved
session. Switching closes and restarts Antigravity and refreshes the quota.
Save open work before switching.

Use the remove button on a profile card, then click it again to confirm removal
from AI Switcher. The active sign-in in Antigravity stays available.

**Check all profile limits** uses standalone `agy usage` to read the saved
profiles, with a pause between checks. If the desktop app is running and a
profile switch is needed, AI Switcher closes it gracefully once and reopens it
after restoring the original profile. Each card shows either its quota reading
or the error for that profile. A failed quota reading does not stop the check.
The scan sends no warm-up prompts. Save your work before starting.

For the Antigravity tray submenu and FriendsHub, AI Switcher keeps the last
verified five-hour summaries locally across restarts. A reading expires at its
earliest reported five-hour reset or five hours after the check, whichever is
earlier. A failed quota check or a newly saved version of a profile invalidates
its old reading. Loading this cache never starts a profile scan.

The bundled `ag-account` helper shares the standalone switcher's profile store
and GNOME Keyring entries. It supports the Antigravity desktop in
`~/Antigravity-x64`, on `PATH`, or at `/opt/antigravity/antigravity`. Set
`AG_SWITCHER_APP` to an absolute path for another installation.

AI Switcher requests a graceful close only. If Antigravity stays open, save your work and close it manually. An interrupted scan records the original profile and window state. On restart AI Switcher attempts to restore that profile only when it can verify the login and saved profile versions. If you signed in independently, review the recovery options on the Antigravity tab.

**Settings → Antigravity** controls retention of new AI Switcher database snapshots. The default is 30 days. Choose 7, 30 or 90 days, or keep all. Saving applies the previewed cleanup. The three newest copies are retained, cleanup pauses during recovery, and existing backups in the standalone switcher's shared directory are untouched.

Limits and warm-up go through `agy`, Google's own Antigravity CLI, which has to be
[installed](https://antigravity.google/docs/getting-started). The app runs it
unmodified in its documented
[headless mode](https://antigravity.google/docs/cli/headless), which
[Google's terms](https://antigravity.google/terms) allow for use from other programs.
`agy` uses its existing sign-in and contacts Google. The app itself does not. It shows
the account's email and limits from the output of `agy`.

- **Limits** – cards retain the last successful reading and reset times across restarts.
  Refresh a profile manually, check all profiles, or switch to a profile to update it.
  The weekly bar uses Gemini limits on this tab and Codex limits on the Codex tab.
  Readings past their reset time or with a failed last check are marked as outdated.
  Failed profiles remain visible and are excluded from automatic switching until a successful check.
  Green shows the remaining quota. On each quota bar, blue grows from left to right
  as time elapses and gray shows the time left until reset. Both are fractions of the used portion.
  The combined weekly bar uses the nearest upcoming reset. If there is no timing
  information, the used portion stays gray.
- **Warm-up** – by hand, automatically after each 5-hour window, or at the times you
  set. It sends one short message to a Gemini model, and to a Claude or GPT model only
  if you choose that too. Nothing is sent when the window is already open or the weekly
  limit is used up. It needs a personal Google plan.
- **Settings → Antigravity** provides separate controls for manual warm-up, automatic
  warm-up, the schedule, and optional automatic switching at the Gemini limit.
  Automatic switching uses another profile only when its available Gemini quota was
  confirmed by a recent reading. To make a profile
  eligible, select it and read its quota. The app allows five minutes between attempts.
- **Right after a reset**, Antigravity can show an unused window as open for a while.
  Automatic warm-up then looks again every 15 minutes, for up to an hour.
- **Tray** – the text next to the tray icon includes Gemini's limits (`AGY`) for up to ten minutes after each reading.

## Command line

Use the packaged `ai-switcher` executable without opening a window.

```sh
ai-switcher list
ai-switcher switch "Work account"
```

`list` marks the selected Codex account with `*`. Masked names appear as
`[hidden]`. Use the full local account ID from the first column or an exact
name to switch. The same running-process checks apply as in the desktop app.
The command never prompts to close Codex. A failed switch exits with status 1
and invalid command arguments with status 2.

## Safe Account Switching

ChatGPT can replace an OAuth refresh token after using it. Once replaced, the
older token may no longer be accepted. Before AI Switcher writes another
account to `~/.codex/auth.json`, it now saves the latest tokens from the account
that is currently active. Switching back therefore restores the current session
instead of an older snapshot.

Token refreshes and account switches are serialized so a background refresh
cannot finish late and overwrite the account you just selected. AI Switcher
also avoids refreshing the active account while Codex or ChatGPT is running;
close the running app before switching accounts.

If an older Codex Switcher version already saved an invalid refresh token, use
**Sign in again** on that card to renew it in place, or remove and re-add it once. An
invalidated token cannot be recovered locally.

### Sign in again after an authentication error

When a saved ChatGPT login expires, choose **Sign in again** on the account card,
select **Generate Login Link** and open the link. Sign in as the original user in
the same workspace. Your saved name, ID and preferences stay intact.

If a manual switch failed because the login expired, Switcher offers the
same sign-in flow and retries that switch once after successful renewal.
It checks again for running Codex sessions and changes to the original
login. A blocked retry leaves the renewed account saved for later use.
Temporary failures such as a network error or rate limit do not start this
flow. A missing refresh token or a terminal error such as `invalid_grant`,
`refresh_token_reused`, `refresh_token_expired` or `refresh_token_invalidated`
requires a fresh sign-in.

For the active account, close Codex (including terminal sessions) or switch to another account first. If Codex is signed in to a different account than the active one in Switcher, re-login is refused so that login is not overwritten. Switcher checks this again before saving so a running Codex process cannot overwrite the renewed credentials. Inactive accounts can be renewed while Codex stays open. Cancelling before the login finishes leaves the saved credentials unchanged. API-key accounts do not use this OAuth flow.

The Linux restart flow recognizes the main ChatGPT process at `/usr/lib/chatgpt/ChatGPT` for your user and reopens it via `/usr/bin/chatgpt`. Recovery reopens the original conversation ID. Other installations may still support manual switching and quota-error recovery.

When a switch needs to close Codex, enable **Auto-resume interrupted conversations after switching** in Settings or the close-and-switch confirmation dialog. Recovery scans local session logs modified in
the last 24 hours, excludes internal subagent sessions, and queues `Continue the previous task.` for up to 32
conversations whose latest failure has the `usage_limit_exceeded` error code
or a message beginning with “You've hit your usage limit.” It skips conversations
already continued, completed, or cancelled, and ignores error text quoted in
chat messages or tool output. On supported Linux installations, it also captures unfinished chats whose logs are open in the Codex process tree before closing. Chats waiting for input or approval are excluded, and log changes are rechecked before delivery. Explicit aborts are never resumed, even if emitted during shutdown. Recovery is off by default and requires a Codex CLI supporting `codex queue`.
Enable desktop reopening as well. After a successful reopen, Switcher opens each
queued conversation and waits up to 60 seconds for its recovery message in a new turn;
queue acceptance alone is not reported as success. An interrupted active Goal resumes
when its thread opens. For a quota-limited Goal, Switcher first reactivates the existing
Goal through Codex's app server while Desktop is closed. Switcher checks for a new Goal
turn and reports when it cannot verify one. If Switcher cannot confirm that the
temporary server has exited, it leaves ChatGPT closed. A direct native Codex launch can time out or disconnect without blocking ChatGPT once the helper process group is gone. AI Switcher recognizes the bundled Codex executable from the supported ChatGPT installation. Custom installs, scripts and unrecognized paths are treated as possible wrappers. Only possible wrappers require
checking for new app servers and a completed protocol exchange, because a
wrapper can start its server outside that group. Check for a remaining server
before reopening Desktop manually. Older Codex rollouts without turn
attribution use message recovery. The entire recovery run is capped
at two minutes, with live progress in the main window. Successful and empty
reports close after three minutes. Reports that need attention stay visible
and offer an **Open conversation** button for affected chats. Conversations not
attempted before the limit are listed too; pending messages
and their receipts are kept to prevent duplicate continuations. A failed or timed-out delivery
is shown in the result. Each continuation includes a unique recovery marker, so
unrelated turns cannot confirm it. If the CLI fails or times out before confirming
queue acceptance, delivery is reported as unknown and requires queue inspection
before resubmitting. Unconfirmed deliveries are remembered across Switcher
restarts, so retrying opens the pending chat without adding another continuation.
When the ID in a rollout filename differs from the ID in its metadata, Switcher
verifies both against the local Codex index. It opens the indexed conversation
and moves its existing recovery item from the old ID when needed.
On Linux, Switcher opens the last viewed local Codex chat when it can read the
saved route for the outgoing account. If recovery opens other chats, Switcher
returns to the last viewed chat after the recovery run. When the saved route
is unavailable, Switcher can open the recovery conversation at desktop startup.
If the queued turn has yet to start, Switcher retries opening the conversation
within the recovery deadline. Each retry uses the original queue item.
Recovery receipts retain safe CLI exit-status or 10-second timeout details across retries. CLI output is not stored. Older receipts remain readable but may lack those details. User-created forks remain eligible for recovery.
This flow applies to switches through the main window that close and reopen Codex;
tray-only switches and switches made while Codex is already closed do not run it.

## Automatic account switching

Enable **Automatically switch Codex accounts** in Settings.
It is off by default. While the desktop Switcher is running, it checks once a
minute and confirms exhaustion at 100% of either reported usage window. Accounts
with credits available are still usable. Unknown quota and failed usage requests
never trigger switching.

Switcher requires confirmed remaining quota in both windows on the destination
account. Accounts with weekly quota left show ⚡ when the reset is within 24 hours
and 🔥 when it is within 4 hours and 30 minutes. It tries 🔥 accounts first and ⚡
accounts second, starting with the earliest reset in each tier. For the other
accounts it starts with the largest weekly remainder. The largest remainder breaks
a tie between urgent reset times.

Choose **Auto-switch priority** under **Other Accounts** in Codex to see this order
from the latest usage readings. The arrow switches between highest and lowest
eligible priority first. The same arrow reverses sorting by limit reset,
remaining quota or subscription expiry.

An earlier 🔥 reset can also prompt a switch while the current account still has
quota. On Linux, this happens with Codex closed or when the supported desktop's
open chat logs confirm that its turns have finished. Unverified activity and
other Codex sessions defer the early switch. The early switch always asks the
desktop to close gracefully. When conversation recovery is enabled, it restores
chats stopped by a quota error during an early switch. Switcher rechecks the
destination quota and active account before acting.

When every active Codex session is a supported desktop app, enabling this setting
permits automatically closing, switching, and reopening without the manual
confirmation dialog, even when manual reopening is disabled, and preserves
conversation recovery when **Auto-resume interrupted conversations after switching**
is enabled. Closing is graceful unless **Force close** was explicitly selected in
Settings. Unsaved work may be lost. If Codex is already closed, only the account
changes. If a terminal CLI session is also running, automatic switching pauses and
leaves all running processes alone. If switching fails after Codex closes,
Switcher tries to reopen the desktop and shows the error.

Automatic switching also waits while Codex is signed in to a different account than
the active one in Switcher, so a login made elsewhere is never overwritten.

Codex extensions in VS Code and Antigravity do not pause automatic switching. As
with a manual switch, their background Codex process is stopped after the switch so
it does not keep using the old account; a response in progress there is interrupted.

The main window shows monitoring, no-capacity, success, and failure status, with a
**Turn off auto-switch** button. A five-minute cooldown follows each switch or
error. Manual switching stays available during quota checks and is blocked only while
an automatic switch is in progress. Turning
off cancels checks before closing starts; an already-started close/switch/reopen
sequence finishes. Quota requests time out after 15 seconds. Keep Switcher running;
quitting stops monitoring.

## Warm-Up

A warm-up sends one minimal request to an account so its current usage window
has activity before you need it.

- **Manual** – warm up a single or all accounts, from the main window or tray menu.
- **Automatic** – when enabled (per account or for all), the app tracks the
  5-hour window when available and warms it after each reset, as long as the
  weekly limit isn't exhausted. If only the weekly window is available, it
  warms once after the weekly reset and automatically returns to the 5-hour
  schedule if that window reappears.
- **Timed** – pick specific times of day (e.g. `08:00`, `13:00`, `18:00`) from
  the **Timed** control in the main window. At each time the app warms saved
  ChatGPT accounts with available usage data and remaining weekly quota, so you control when
  your 5-hour windows start instead of letting them drift.

For Codex, the desktop app and `ai-switcher-web` share one schedule and history
in `~/.codex-switcher/auto-warmup.json`. Leave either host running. Browser
tabs and the main window can be closed. Times follow the host’s local clock.
A scheduled minute runs once per day for each account. If it coincides with
an automatic warm-up, one successful request counts for both. Missed times
are skipped. Failed requests do not count as successful warm-ups.

The host keeps existing desktop automatic settings. Browser-only choices
need to be enabled again. If you previously set times locally, open **Timed**
and choose **Use previous times** to copy them to an empty host schedule.
Check the displayed time zone before enabling it.

## Disclaimer

This tool is designed **exclusively for individuals who personally own the OpenAI/ChatGPT and Claude accounts they add**. It is intended to help users manage their own accounts more conveniently.

**This tool is NOT intended for:**

- Sharing accounts between multiple users
- Circumventing OpenAI's terms of service
- Any form of account pooling or credential sharing

By using this software, you agree that you are the rightful owner of all accounts you add to the application. The authors are not responsible for any misuse or violations of OpenAI's terms of service.

## Versioning

Use the version bump helper to keep the AI Switcher version in sync across Tauri, Cargo, and the frontend. Update `codex-switcher-base.json` when you bring in a new upstream base. The window and release titles show both versions, and **Settings → About** also shows the full upstream commit.

```bash
# Exact version
pnpm version:bump 0.2.1

# Semver bumps
pnpm version:patch
pnpm version:minor
pnpm version:major

# Prepare a release commit and tag
# This prompts for a short release note and runs the version bump first.
pnpm release patch

# Prepare and push a release tag
pnpm release patch -- --push

# For non-interactive use, pass the note explicitly.
pnpm release patch -- --push --note "Fixed account switching issues"
```

Attach the Linux package as `ai-switcher_VERSION_amd64.deb` to a stable GitHub
release tagged `vVERSION` (for example, `v0.4.9`). The updater checks the SHA-256
digest from GitHub and verifies the Debian package name, version and architecture.
