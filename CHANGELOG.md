# Changelog

## 2.1.3 — 2026-11-30

### Fixed

- Obsidian's back/forward arrows now follow the current HTML page's navigation history before returning to other files, preserving the live page and its inputs.
- Support hash changes and scripted `pushState`/`replaceState` navigation, including fragment URLs in HTML pages with an injected resource base.

## 2.1.2 — 2026-11-30

### Fixed

- Restore HTML tab switching and hash routing (such as `#artifacts` and `#chat/...`) when the fragment has no matching element ID.
- Respect navigation already handled by the page's own click handlers.
- Handle malformed encoded fragments without interrupting anchor navigation.
