# Changelog

## 2.1.2 — 2026-11-30

### Fixed

- Restore HTML tab switching and hash routing (such as `#artifacts` and `#chat/...`) when the fragment has no matching element ID.
- Respect navigation already handled by the page's own click handlers.
- Handle malformed encoded fragments without interrupting anchor navigation.
