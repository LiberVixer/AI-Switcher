# Contributing to AI Switcher

Use [Issues](https://github.com/LiberVixer/AI-Switcher/issues) for bugs and feature requests. For security reports, see [SECURITY.md](SECURITY.md).

For Linux bugs, include the AI Switcher version, distribution, affected provider and steps that reproduce the problem. Remove account names, email addresses, private paths and sign-in data from screenshots and logs. A test account or synthetic example is enough for most reports.

For changes, follow the [build instructions](docs/guide.md#build-from-source) and run the relevant checks.

```sh
pnpm test
cargo test --locked --manifest-path src-tauri/Cargo.toml
python3 -B tests/antigravity_faults.py
python3 -B tests/antigravity_helper.py
```

When changing text in the app, update the catalogs in `src/i18n/`. Use the release build script in the guide to create public packages. It removes local build paths and checks the package before it is uploaded.
