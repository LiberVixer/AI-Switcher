<div align="center">
  <img src="src-tauri/icons/logo.svg" height="96" width="96" alt="">
  <h1>适用于 Linux 的 AI Switcher</h1>
  <p><a href="README.md">English</a> · <a href="README.ru.md">Русский</a> · <a href="README.uk.md">Українська</a> · <a href="README.be.md">Беларуская</a> · <a href="README.fr.md">Français</a> · <a href="README.es.md">Español</a> · <a href="README.hi.md">हिन्दी</a> · <strong>简体中文</strong> · <a href="README.ja.md">日本語</a> · <a href="README.ar.md">العربية</a></p>
  <p><strong>在同一个面板管理你的 Codex、Claude 和 Google Antigravity 账号。</strong><br>查看当前登录账号和剩余额度，也可以从应用窗口或系统托盘切换自己的账号。</p>
  <p>
    <a href="https://github.com/LiberVixer/AI-Switcher/releases/latest"><strong>下载 · Linux x86-64</strong></a>
    · <a href="https://github.com/LiberVixer/AI-Switcher/releases/tag/v0.5.13">发行说明</a>
    · <a href="https://github.com/LiberVixer/AI-Switcher/tree/v0.5.13">源代码</a>
  </p>
  <p><code>v0.5.13</code> · <code>CS 0.2.29</code> · <code>MIT</code></p>
  <a href="docs/screenshots/zh-CN/codex.webp"><img src="docs/screenshots/zh-CN/codex.webp" width="840" alt="Codex · 简体中文"></a>
</div>

## 功能

- **Codex** — 切换账号，查看五小时和每周额度，并可开启定时预热或自动切换。在受支持的 Linux 版 ChatGPT 上，可以重新打开窗口并继续中断的对话。
- **Claude · Beta** — 管理你自己的 Claude Code 账号，查看已保存的桌面端和终端登录状态、检查额度并切换账号。
- **Antigravity · Beta** — 通过 Google 的 agy 命令行工具管理配置并检查额度。批量检查结束后会恢复原配置，测量结果在重启后仍可查看。

界面和功能取决于已安装的客户端。

## 界面截图

<table>
  <tr>
    <th width="50%">Claude</th>
    <th width="50%">Antigravity</th>
  </tr>
  <tr>
    <td><a href="docs/screenshots/zh-CN/claude.webp"><img src="docs/screenshots/zh-CN/claude.webp" width="440" alt="Claude · 简体中文"></a></td>
    <td><a href="docs/screenshots/zh-CN/antigravity.webp"><img src="docs/screenshots/zh-CN/antigravity.webp" width="440" alt="Antigravity · 简体中文"></a></td>
  </tr>
</table>

<details>
  <summary>界面语言、系统托盘和每日更新检查设置</summary>
  <br>
  <a href="docs/screenshots/zh-CN/settings.webp"><img src="docs/screenshots/zh-CN/settings.webp" width="460" alt="界面语言、系统托盘和每日更新检查设置 · 简体中文"></a>
</details>

*截图使用虚构账号和示例额度。* [所有语言的截图](docs/screenshots.md#zh-cn).

## 安装

下载适用于 Linux Mint、Ubuntu 或兼容发行版的 amd64 Debian 软件包。使用系统包管理器安装，然后打开 AI Switcher。在常规设置中选择语言。

```sh
sudo apt install ./ai-switcher_0.5.13_amd64.deb
```

[.deb](https://github.com/LiberVixer/AI-Switcher/releases/download/v0.5.13/ai-switcher_0.5.13_amd64.deb) · [SHA-256](https://github.com/LiberVixer/AI-Switcher/releases/download/v0.5.13/SHA256SUMS.txt)

## 构建与贡献

源代码采用 MIT 许可证。0.5.13 版本基于 Codex Switcher 0.2.29。指南介绍了配置、加密导出、本地网页面板和源码构建。

[英文用户指南](docs/guide.md) · [源代码 · TAR.GZ](https://github.com/LiberVixer/AI-Switcher/archive/refs/tags/v0.5.13.tar.gz) · [Contributing](CONTRIBUTING.md) · [MIT](LICENSE)

[报告问题](https://github.com/LiberVixer/AI-Switcher/issues/new/choose) · [Security](SECURITY.md) · [分享](branding/README.md)
