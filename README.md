# Metakit+

Chrome Extension (Manifest V3) for **Facebook, Messenger & Instagram** — local-only message & media vault with unsent message recovery and native-styled media downloading.

## Features

- **Unsent Message & Media Recovery (Facebook Messenger Cloud + E2EE & Instagram Direct)**
  - Captures messages, edits, images, GIFs, stickers, videos, voice clips, files, and link previews locally in IndexedDB.
  - Edits unsent Messenger bubbles **in-place** with automatic theme contrast detection.
  - Hooks Meta Lightspeed `ReStore` (Facebook/Messenger) and Instagram Relay `SlideMessage` store.
- **Full-Page Vault & Popup**
  - Messenger-faithful 3-panel Vault (`Đoạn chat` sidebar, chronological chat view, drill-down media/files/links panel with month grouping, fullscreen ambient-blur filmstrip lightbox).
  - Supports Dark / Light / System themes and direct jump links to `/messages/t/...`, `/messages/e2ee/t/...`, and `/direct/t/...`.
- **Native-Styled Media Downloader (Facebook & Instagram)**
  - **Stories** (Photos & HD Videos with audio) via header toolbar icon.
  - **Voice Messages** (including on-demand E2EE decryption) via native `⋮` menu item (`Tải xuống âm thanh`) with true format detection (`.m4a`, `.ogg`, `.mp3`).
  - **Posts, Comments, Carousels, Photo Viewer & Reels** via non-intrusive translucent glass corner icon / Photo Viewer toolbar button.

## Local Installation

1. Open `chrome://extensions/` in Chrome (or Chromium-based browser).
2. Enable **Developer mode** (top right).
3. Click **Load unpacked** and select this repository folder.

## Self-Check

```bash
node tests/self-check.mjs
```

## Privacy

All captured messages and media blobs are stored strictly **locally** in your browser's IndexedDB. Nothing is ever sent to any external server.
