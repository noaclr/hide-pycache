# Changelog

All notable changes to **Hide PyCache & Files** will be documented in this file.

## [1.0.1] - 2026-12-02

### Fixed
- Automatically restore extension-managed `files.exclude` and `search.exclude` entries on deactivate/uninstall (with per-editor uninstall isolation, multi-window and same-workspace host tracking, `.code-workspace` support, and UTF-8 BOM / comment-preserving JSONC cleanup).
- Preserve pre-existing user `files.exclude` rules, explicit `false` overrides, and `{ "when": ... }` clauses without overwriting or deleting them.
- Store global managed pattern state in `globalState` instead of `workspaceState` so switching workspaces never orphans global excludes.
- Prevent workspace overrides from clobbering global excludes in other open windows, and isolate workspace-only pauses to workspace `disabledPatterns`.
- Keep root-level right-click **Hide in Workspace** scoped to workspace root (`./name`), escape literal glob characters in paths, hide context-only commands from Command Palette, and reduce VSIX size by excluding redundant bundled screenshots.

## [1.0.0] - 2026-12-02

### Added
- Built-in cache and clutter presets (`__pycache__`, `*.pyc`/`*.pyo`/`*.pyd`, `.pytest_cache`, `.mypy_cache`, `.ruff_cache`, `*.egg-info`/`.eggs`, `.DS_Store`/`Thumbs.db` enabled by default; `.coverage`/`htmlcov`, `.venv`/`venv`, `node_modules` opt-in).
- Safe `files.exclude` and optional `search.exclude` reconciliation that preserves unrelated user rules and explicit `false` overrides.
- Global-first default scope (`hidePycache.targetScope: "global"`) so Git repositories are never cluttered with `.vscode/settings.json` unless explicitly hiding per workspace.
- Explorer right-click **Hide in Explorer** submenu with **Hide in Workspace** and **Hide Globally (All Workspaces)** actions (toggleable via `hidePycache.showContextMenu`).
- Configurable quick-toggle UI (`hidePycache.uiLocation`: `statusBar`, `sidebar`, `both`, or `none`) with live QuickPick manager, scope tags (`Global` / `Workspace`), inline pattern removal, bulk preset toggles, and **Reset Presets to Defaults**.
