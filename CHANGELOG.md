# Changelog

## 2.1.6 — 2026-12-07

### Changed

- Default new installations to Unrestricted mode so scripted tabs, prototypes and interactive pages work immediately. Existing saved modes are preserved.
- Show a compact preview status explaining whether scripts can run, with trusted-HTML guidance and instructions for restricted previews.
- Clarify operating modes and setting retention in both README languages.

## 2.1.5 — 2026-12-01

### Fixed

- Declare the ES2021 browser libraries explicitly so community review can resolve modern JavaScript APIs without ambient Node types.
- Add browser-only type regression tests for navigation and saved form parsing.
- Use English for the default README and retain the complete Chinese guide in `README.zh-CN.md`.

## 2.1.4 — 2026-12-01

### Fixed

- Replace unsafe and implicit types with typed view state, form data, hotkeys, and external library interfaces; validate saved form values before restoring.
- Restore all recommended lint checks and remove deprecated DOM APIs, unused code, and unsupported build dependencies.
- Add searchable declarative settings while retaining the legacy settings page for older Obsidian versions.
- Update dependencies and document installation and usage in both Chinese and English.
- Release only Obsidian's supported assets, with GitHub build provenance attestations and automated quality checks.

## 2.1.3 — 2026-11-30

### Fixed

- Obsidian's back/forward arrows now follow the current HTML page's navigation history before returning to other files, preserving the live page and its inputs.
- Support hash changes and scripted `pushState`/`replaceState` navigation, including fragment URLs in HTML pages with an injected resource base.

## 2.1.2 — 2026-11-30

### Fixed

- Restore HTML tab switching and hash routing (such as `#artifacts` and `#chat/...`) when the fragment has no matching element ID.
- Respect navigation already handled by the page's own click handlers.
- Handle malformed encoded fragments without interrupting anchor navigation.
