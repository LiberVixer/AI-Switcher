<div align="center">
  <img src="src-tauri/icons/logo.svg" width="104" height="104" alt="">
  <h1>AI Switcher</h1>
  <p><strong>One Linux dashboard for Codex, Claude and Google Antigravity.</strong></p>
  <p>Switch between your own accounts, see how much quota is left, and pick up interrupted Codex work.</p>
  <p>
    <a href="https://github.com/LiberVixer/AI-Switcher/releases/latest"><strong>Download for Linux</strong></a>
    · <a href="docs/guide.md">User guide</a>
    · <a href="https://github.com/LiberVixer/AI-Switcher/issues">Issues</a>
  </p>
  <p><code>Linux x86-64</code> · <code>MIT</code> · <code>10 languages</code></p>
</div>

[English](#what-you-can-do) · [Русский](docs/languages.md#ru) · [Українська](docs/languages.md#uk) · [Беларуская](docs/languages.md#be) · [Français](docs/languages.md#fr) · [Español](docs/languages.md#es) · [हिन्दी](docs/languages.md#hi) · [简体中文](docs/languages.md#zh-cn) · [日本語](docs/languages.md#ja) · [العربية](docs/languages.md#ar)

![AI Switcher showing the active Codex account and saved accounts with five-hour and weekly limits](docs/screenshots/codex.webp)

## What you can do

| Workspace | Features |
| --- | --- |
| **Codex** | Switch from the dashboard or tray, see usage and reset times, and enable scheduled warm-up or automatic switching. On supported ChatGPT for Linux setups, reopen the desktop app and resume interrupted conversations. |
| **Claude Beta** | Manage your own Claude Code accounts, switch between saved sign-ins, and view available usage and warm-up controls. |
| **Antigravity Beta** | Manage desktop profiles, check all profile limits through Google's `agy` CLI, and restore the original profile after a check. Saved limit readings and reset times stay visible across restarts. |

The Codex and Antigravity tabs show a weekly quota bar with the combined remaining percentage and the time until the next reset. Outdated readings are marked. Settings include language, tray behavior and optional daily checks for stable releases.

<table>
  <tr>
    <td width="50%"><img src="docs/screenshots/antigravity.webp" alt="Antigravity profiles and limit cards"><br><strong>Antigravity profiles</strong></td>
    <td width="50%"><img src="docs/screenshots/settings.webp" alt="General settings including language and tray options"><br><strong>Settings</strong></td>
  </tr>
</table>

*Screenshots show demonstration accounts and sample usage.*

## Install on Linux

1. Download the `amd64.deb` from the [latest stable release](https://github.com/LiberVixer/AI-Switcher/releases/latest).
2. Open it in your package installer on Linux Mint, Ubuntu or another compatible Debian-based distribution.
3. Launch **AI Switcher** from the app menu. Set your interface language in **Settings → General Settings**.

Use **Settings → About → Check for Updates** to look for new versions. AI Switcher can check daily while it runs, download a newer package and prompt you before installation. See the [user guide](docs/guide.md) for provider setup, encrypted exports, the local Codex browser dashboard and building from source.

## Project

AI Switcher is an MIT-licensed Linux fork of [Lampese/Codex Switcher](https://github.com/Lampese/codex-switcher). The app shows both versions in the title and records the upstream commit in **Settings → About**. Use only accounts you own and follow your providers' terms.

[User guide](docs/guide.md) · [Contributing](CONTRIBUTING.md) · [Security](SECURITY.md) · [License](LICENSE)
