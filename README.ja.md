<div align="center">
  <img src="src-tauri/icons/logo.svg" height="96" width="96" alt="">
  <h1>Linux 向け AI Switcher</h1>
  <p><a href="README.md">English</a> · <a href="README.ru.md">Русский</a> · <a href="README.uk.md">Українська</a> · <a href="README.be.md">Беларуская</a> · <a href="README.fr.md">Français</a> · <a href="README.es.md">Español</a> · <a href="README.hi.md">हिन्दी</a> · <a href="README.zh.md">简体中文</a> · <strong>日本語</strong> · <a href="README.ar.md">العربية</a></p>
  <p><strong>Codex、Claude、Google Antigravity のアカウントを一つの画面で管理。</strong><br>現在のログインと残りの利用枠を確認し、ウィンドウやシステムトレイから自分のアカウントを切り替えられます。</p>
  <p>
    <a href="https://github.com/LiberVixer/AI-Switcher/releases/latest"><strong>ダウンロード · Linux x86-64</strong></a>
    · <a href="https://github.com/LiberVixer/AI-Switcher/releases/tag/v0.5.13">リリースノート</a>
    · <a href="https://github.com/LiberVixer/AI-Switcher/tree/v0.5.13">ソースコード</a>
  </p>
  <p><code>v0.5.13</code> · <code>CS 0.2.29</code> · <code>MIT</code></p>
  <a href="docs/screenshots/ja/codex.webp"><img src="docs/screenshots/ja/codex.webp" width="840" alt="Codex · 日本語"></a>
</div>

## 主な機能

- **Codex** — アカウントを切り替え、5 時間と週間の利用枠を確認できます。定時ウォームアップと自動切り替えにも対応しています。対応する Linux 版 ChatGPT では、ウィンドウを開き直して中断した会話を再開できます。
- **Claude · Beta** — 自分の Claude Code アカウントを管理できます。デスクトップとターミナルの保存済みログインを確認し、利用枠を調べてアカウントを切り替えられます。
- **Antigravity · Beta** — Google の agy CLI でプロファイルを管理し、利用枠を確認できます。一括確認の後は元のプロファイルに戻り、結果はアプリを閉じた後も保存されます。

表示と機能はインストール済みのクライアントによって異なります。

## スクリーンショット

<table>
  <tr>
    <th width="50%">Claude</th>
    <th width="50%">Antigravity</th>
  </tr>
  <tr>
    <td><a href="docs/screenshots/ja/claude.webp"><img src="docs/screenshots/ja/claude.webp" width="440" alt="Claude · 日本語"></a></td>
    <td><a href="docs/screenshots/ja/antigravity.webp"><img src="docs/screenshots/ja/antigravity.webp" width="440" alt="Antigravity · 日本語"></a></td>
  </tr>
</table>

<details>
  <summary>言語、システムトレイ、毎日の更新確認の設定</summary>
  <br>
  <a href="docs/screenshots/ja/settings.webp"><img src="docs/screenshots/ja/settings.webp" width="460" alt="言語、システムトレイ、毎日の更新確認の設定 · 日本語"></a>
</details>

*スクリーンショットには架空のアカウントとサンプルの利用枠を使用しています。* [全言語のギャラリー](docs/screenshots.md#ja).

## インストール

Linux Mint、Ubuntu または互換のディストリビューション向けに amd64 Debian パッケージをダウンロードします。パッケージマネージャーでインストールして AI Switcher を開き、一般設定から言語を選択します。

```sh
sudo apt install ./ai-switcher_0.5.13_amd64.deb
```

[.deb](https://github.com/LiberVixer/AI-Switcher/releases/download/v0.5.13/ai-switcher_0.5.13_amd64.deb) · [SHA-256](https://github.com/LiberVixer/AI-Switcher/releases/download/v0.5.13/SHA256SUMS.txt)

## ビルドと貢献

ソースコードは MIT ライセンスで公開しています。0.5.13 は Codex Switcher 0.2.29 に基づいています。ガイドにはセットアップ、暗号化エクスポート、ローカル Web ダッシュボード、ソースからのビルド手順があります。

[英語ガイド](docs/guide.md) · [ソースコード · TAR.GZ](https://github.com/LiberVixer/AI-Switcher/archive/refs/tags/v0.5.13.tar.gz) · [Contributing](CONTRIBUTING.md) · [MIT](LICENSE)

[不具合を報告](https://github.com/LiberVixer/AI-Switcher/issues/new/choose) · [Security](SECURITY.md) · [共有](branding/README.md)
