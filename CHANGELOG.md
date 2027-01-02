# AI Switcher changelog

## 0.5.13

- Wait for a fresh quota reading after a reset before switching away from a Codex account with stale data.
- Verify the selected account before reopening the previous Codex chat during a switch.

## 0.5.12

- On Linux, reopen the last viewed local Codex conversation after switching accounts.
- Dismiss successful or empty recovery reports after three minutes and keep reports that need attention visible.

## 0.5.11

- The Codex account list defaults to auto-switch priority, with the highest-priority candidates first.

## 0.5.10

- On Linux, launch Codex directly into the conversation being recovered and retry opening that chat if its queued turn has not started yet.

## 0.5.9

- Codex recovery opens the indexed ID of a renamed chat and reuses a continuation already queued under its old ID.

## 0.5.8

- Restore Codex conversations stopped by a quota error when an urgent account prompts an early switch.

## 0.5.7

- The Codex account list offers sorting by reset, remaining quota, subscription expiry or auto-switch priority, with a separate direction button.

## 0.5.6

- Codex cards mark weekly resets within 24 hours with ⚡ and resets within 4 hours and 30 minutes with 🔥.
- Codex auto-switch favors earlier weekly resets on accounts with both limits available. A 🔥 account can prompt an early switch at a confirmed stopping point.

## 0.5.5

- On every quota bar, blue grows as time elapses, gray shows the time until reset, and green shows the remaining quota.

## 0.5.4

- Five-hour quota bars use the reset clock in account cards and the tray, including when usage and reset data arrive in separate fields.
- Saved quota readings are marked as outdated after their recorded reset time.

## 0.5.3

- All quota bars, including the combined weekly bar and the tray popup, use green for remaining quota, blue for time until reset, and gray for elapsed time.

## 0.5.2

- The close button quits AI Switcher. The app attempts a normal shutdown before forcing its own process to exit after 15 seconds.

## 0.5.1

- Switch Antigravity profiles saved before unified-session fields were introduced. Existing profiles can be used without signing in again.

## [0.5.0](https://github.com/LiberVixer/AI-Switcher/releases/tag/v0.5.0)

- Green-arrow app logo and a close-to-tray button beside the main menu.
- Package checks catch private build paths and sensitive files before release.
- The packaged web dashboard includes its own assets.
- Codex Switcher base version 0.2.29.

## [0.4.10](https://github.com/LiberVixer/AI-Switcher/releases/tag/v0.4.10)

- Antigravity scan recovery, safer profile changes and removal, and optional backup cleanup.
- Codex account deletion and automatic switch cancellation fixes.
- Outdated quota warnings and better retries for GitHub updates.

## [0.4.9](https://github.com/LiberVixer/AI-Switcher/releases/tag/v0.4.9)

- Daily stable-release checks and local installation of verified updates.
- Antigravity profile management and a console quota scan.
- Combined weekly quota bars for Codex and Antigravity.

## [0.3.0](https://github.com/LiberVixer/AI-Switcher/releases/tag/v0.3.0)

- First public AI Switcher release for Linux with its own package, version and selected interface language.
