# Metakit+

Chrome Extension (Manifest V3) built with **React + Vite + `lucide-react` (Bun)** for **Facebook, Messenger & Instagram** — local-only unsent message & media vault plus native-styled media downloading.

## Features

- **Unsent Message & Media Recovery (Facebook Messenger Cloud + E2EE & Instagram Direct)**
  - Captures messages, edits, images, GIFs, stickers, videos, voice clips, files, and link previews locally in IndexedDB.
  - Edits unsent Messenger bubbles **in-place** with automatic theme contrast detection.
  - Hooks Meta Lightspeed `ReStore` (Facebook/Messenger) and Instagram Relay `SlideMessage` store.
- **Full-Page Vault & Redesigned Popup (React + `lucide-react`)**
  - Messenger-faithful 3-panel Vault (`Đoạn chat` sidebar, chronological chat view, drill-down media/files/links panel with month grouping, fullscreen ambient-blur filmstrip lightbox).
  - Minimalist Popup with live search, direct jump links (`/messages/t/...`, `/messages/e2ee/t/...`, `/direct/t/...`), and Dark / Light / System themes.
- **Native-Styled Media Downloader (Facebook & Instagram)**
  - **Stories** (Photos & HD Videos with audio) via header toolbar icon.
  - **Voice Messages** (including on-demand E2EE decryption) via native `⋮` menu item (`Tải xuống âm thanh`) with true format detection (`.m4a`, `.ogg`, `.mp3`).
  - **Posts, Comments, Carousels, Photo Viewer & Reels** via subtle translucent glass corner icon / Photo Viewer toolbar button.
  - Human-readable filenames (`fb_photo_<Author>_YYYYMMDD-HHmmss.jpg`, `ig_story_<username>_YYYYMMDD-HHmmss.mp4`, etc.).

## Build & Local Installation (Bun)

```bash
bun install
bun run build
```

1. Open `chrome://extensions/` in Chrome (or any Chromium-based browser).
2. Enable **Developer mode** (top right).
3. Click **Load unpacked** and select the **`dist/`** directory.

For development watch mode:

```bash
bun run dev
```

## Self-Check

```bash
bun test
```

## Privacy

All captured messages and media blobs are stored strictly **locally** in your browser's IndexedDB. Nothing is ever sent to any external server.
