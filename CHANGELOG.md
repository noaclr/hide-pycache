# Changelog

All notable changes to **Hide PyCache & Files** will be documented in this file.

## [1.0.0] - 2026-12-02

### Added
- Built-in cache and clutter presets (`__pycache__`, `*.pyc`/`*.pyo`/`*.pyd`, `.pytest_cache`, `.mypy_cache`, `.ruff_cache`, `*.egg-info`/`.eggs`, `.DS_Store`/`Thumbs.db` enabled by default; `.coverage`/`htmlcov`, `.venv`/`venv`, `node_modules` opt-in).
- Safe `files.exclude` and optional `search.exclude` reconciliation that preserves unrelated user rules and explicit `false` overrides.
- Global-first default scope (`hidePycache.targetScope: "global"`) so Git repositories are never cluttered with `.vscode/settings.json` unless explicitly hiding per workspace.
- Explorer right-click **Hide in Explorer** submenu with **Hide in Workspace** and **Hide Globally (All Workspaces)** actions (toggleable via `hidePycache.showContextMenu`).
- Configurable quick-toggle UI (`hidePycache.uiLocation`: `statusBar`, `sidebar`, `both`, or `none`) with live QuickPick manager, scope tags (`Global` / `Workspace`), inline pattern removal, bulk preset toggles, and **Reset Presets to Defaults**.
