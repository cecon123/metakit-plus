(() => {
  'use strict';

  if (window.__FB_UNSENT_SAVER_CONTENT__) return;
  window.__FB_UNSENT_SAVER_CONTENT__ = true;

  const MSG_SRC_MAIN = '__FB_UNSENT_SAVER_MAIN__';
  const MSG_SRC_ISO = '__FB_UNSENT_SAVER_ISO__';
  const IS_INSTAGRAM = location.hostname.includes('instagram.com');
  const UPLOAD_CHUNK_SIZE = 1024 * 1024; // 1MB raw bytes per chunk

  let contextAlive = true;
  let cachedSettings = { enabled: true, showInlineRecovered: true, showMediaDownloadButtons: true };

  // Safe RPC wrapper that never throws if extension is reloaded
  function sendBg(msg) {
    if (!contextAlive) return Promise.resolve(null);
    return new Promise((resolve) => {
      try {
        chrome.runtime.sendMessage(msg, (resp) => {
          if (chrome.runtime.lastError) {
            const m = chrome.runtime.lastError.message || '';
            if (m.includes('Extension context invalidated')) contextAlive = false;
            resolve(null);
            return;
          }
          resolve(resp && resp.ok ? resp.data : null);
        });
      } catch {
        contextAlive = false;
        resolve(null);
      }
    });
  }

  // Reusable Port for binary blob uploads (E2EE) & downloads (inline unsent media)
  let mediaPort = null;
  let reqSeq = 0;
  const uploadAckWaiters = new Map(); // transferId -> resolve(skip)
  const readWaiters = new Map();      // reqId -> { meta, chunks, resolve, reject }

  function ensureMediaPort() {
    if (!contextAlive) return null;
    if (mediaPort) return mediaPort;
    try {
      mediaPort = chrome.runtime.connect({ name: 'fb-unsent-media' });
      mediaPort.onMessage.addListener((msg) => {
        if (msg.type === 'UPLOAD_ACK') {
          const fn = uploadAckWaiters.get(msg.transferId);
          if (fn) {
            uploadAckWaiters.delete(msg.transferId);
            fn(Boolean(msg.skip));
          }
        } else if (msg.type === 'READ_META') {
          const w = readWaiters.get(msg.reqId);
          if (w) {
            w.meta = msg;
            w.chunks = new Array(msg.totalChunks);
          }
        } else if (msg.type === 'READ_CHUNK') {
          const w = readWaiters.get(msg.reqId);
          if (w && w.chunks) {
            w.chunks[msg.index] = base64ToBytes(msg.data);
          }
        } else if (msg.type === 'READ_END') {
          const w = readWaiters.get(msg.reqId);
          if (w) {
            readWaiters.delete(msg.reqId);
            const blob = new Blob(w.chunks.filter(Boolean), {
              type: w.meta?.mimeType || 'application/octet-stream',
            });
            w.resolve({ blob, mimeType: w.meta?.mimeType || blob.type, filename: w.meta?.filename || '' });
          }
        } else if (msg.type === 'READ_ERROR') {
          const w = readWaiters.get(msg.reqId);
          if (w) {
            readWaiters.delete(msg.reqId);
            w.resolve(null);
          }
        }
      });
      mediaPort.onDisconnect.addListener(() => {
        mediaPort = null;
        for (const fn of uploadAckWaiters.values()) fn(true);
        uploadAckWaiters.clear();
        for (const w of readWaiters.values()) w.resolve(null);
        readWaiters.clear();
      });
      return mediaPort;
    } catch {
      contextAlive = false;
      return null;
    }
  }

  function bytesToBase64(uint8) {
    let binary = '';
    const step = 0x8000;
    for (let i = 0; i < uint8.length; i += step) {
      binary += String.fromCharCode.apply(null, uint8.subarray(i, i + step));
    }
    return btoa(binary);
  }

  function base64ToBytes(b64) {
    const bin = atob(b64);
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  }

  async function uploadE2EEBlob(payload) {
    const port = ensureMediaPort();
    if (!port || !payload?.blob) return;
    const transferId = `up_${++reqSeq}`;

    const skip = await new Promise((resolve) => {
      const timer = setTimeout(() => {
        uploadAckWaiters.delete(transferId);
        resolve(true);
      }, 15_000);
      uploadAckWaiters.set(transferId, (val) => {
        clearTimeout(timer);
        resolve(val);
      });
      try {
        port.postMessage({
          type: 'UPLOAD_START',
          transferId,
          attachmentId: payload.attachmentId,
          blobKey: payload.blobKey,
          mimeType: payload.mimeType,
          filename: payload.filename,
          size: payload.size,
          isPreview: payload.isPreview,
        });
      } catch {
        clearTimeout(timer);
        uploadAckWaiters.delete(transferId);
        resolve(true);
      }
    });

    if (skip) return;

    try {
      const buf = new Uint8Array(await payload.blob.arrayBuffer());
      for (let offset = 0; offset < buf.byteLength; offset += UPLOAD_CHUNK_SIZE) {
        const slice = buf.subarray(offset, offset + UPLOAD_CHUNK_SIZE);
        const p = ensureMediaPort();
        if (!p) return;
        p.postMessage({
          type: 'UPLOAD_CHUNK',
          transferId,
          data: bytesToBase64(slice),
        });
      }
      const p = ensureMediaPort();
      if (p) p.postMessage({ type: 'UPLOAD_END', transferId });
    } catch {}
  }

  function fetchBlobFromBg(blobKey) {
    const port = ensureMediaPort();
    if (!port || !blobKey) return Promise.resolve(null);
    const reqId = `rd_${++reqSeq}`;
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        readWaiters.delete(reqId);
        resolve(null);
      }, 20_000);
      readWaiters.set(reqId, {
        meta: null,
        chunks: null,
        resolve: (val) => {
          clearTimeout(timer);
          resolve(val);
        },
      });
      try {
        port.postMessage({ type: 'READ_BLOB', reqId, blobKey });
      } catch {
        clearTimeout(timer);
        readWaiters.delete(reqId);
        resolve(null);
      }
    });
  }

  // --- Track active object URLs tied to mounted Shadow DOM cards so we never leak RAM ---
  const mountedCards = new Map(); // hostEl -> Set<objectUrl>

  function cleanupDetachedCards() {
    for (const [host, urls] of mountedCards) {
      if (!host.isConnected) {
        for (const u of urls) {
          try { URL.revokeObjectURL(u); } catch {}
        }
        mountedCards.delete(host);
      }
    }
  }
  setInterval(cleanupDetachedCards, 15_000);

  function isFacebookDarkMode() {
    const html = document.documentElement;
    if (html.classList.contains('__fb-dark-mode')) return true;
    if (html.classList.contains('__fb-light-mode')) return false;
    if (IS_INSTAGRAM && document.body) {
      const bg = getComputedStyle(document.body).backgroundColor || '';
      const m = /rgba?\(\s*(\d+),\s*(\d+),\s*(\d+)/.exec(bg);
      if (m) return (0.299 * Number(m[1]) + 0.587 * Number(m[2]) + 0.114 * Number(m[3])) / 255 < 0.45;
    }
    return window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches;
  }

  function fmtBytes(bytes) {
    if (!bytes || bytes <= 0) return '';
    const u = ['B', 'KB', 'MB', 'GB'];
    const i = Math.min(Math.floor(Math.log(bytes) / Math.log(1024)), u.length - 1);
    const v = bytes / Math.pow(1024, i);
    return `${v >= 10 || i === 0 ? v.toFixed(0) : v.toFixed(1)} ${u[i]}`;
  }

  function fmtTime(ms) {
    const n = Number(ms);
    if (!n) return '';
    const d = new Date(n);
    return d.toLocaleTimeString('vi-VN', { hour: '2-digit', minute: '2-digit' }) +
      ' ' + d.toLocaleDateString('vi-VN', { day: '2-digit', month: '2-digit' });
  }

  function fmtDuration(ms) {
    const s = Math.max(0, Math.round((Number(ms) || 0) / 1000));
    return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
  }

  function triggerDownload(blob, filename, mimeType) {
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    const ext = (mimeType || '').split('/')[1]?.split(';')[0] || 'bin';
    a.download = filename || `messenger_saved_${Date.now()}.${ext}`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 5000);
  }

  const SVG_NS = 'http://www.w3.org/2000/svg';
  // Crisp Lucide-precision SVG glyphs for in-page Facebook & Instagram overlays
  const INLINE_ICONS = {
    undo: '<path d="M3 12a9 9 0 1 0 9-9 9.75 9.75 0 0 0-6.74 2.74L3 8" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/><path d="M3 3v5h5" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/>',
    copy: '<rect width="14" height="14" x="8" y="8" rx="2" ry="2" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/><path d="M4 16c-1.1 0-2-.9-2-2V4c0-1.1.9-2 2-2h10c1.1 0 2 .9 2 2" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/>',
    check: '<path d="M20 6 9 17l-5-5" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"/>',
    vault: '<path d="M15 3h6v6" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/><path d="M10 14 21 3" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/><path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/>',
    download: '<path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/><polyline points="7 10 12 15 17 10" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/><line x1="12" x2="12" y1="15" y2="3" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/>',
    downloadIg: '<path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/><polyline points="7 10 12 15 17 10" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/><line x1="12" x2="12" y1="15" y2="3" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/>',
    file: '<path d="M15 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7Z" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/><path d="M14 2v4a2 2 0 0 0 2 2h4" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/>',
    audio: '<path d="M12 2a3 3 0 0 0-3 3v7a3 3 0 0 0 6 0V5a3 3 0 0 0-3-3Z" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/><path d="M19 10v2a7 7 0 0 1-14 0v-2" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/><line x1="12" x2="12" y1="19" y2="22" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/>',
    album: '<path d="m12.83 2.18a2 2 0 0 0-1.66 0L2.6 6.08a1 1 0 0 0 0 1.83l8.58 3.91a2 2 0 0 0 1.66 0l8.58-3.9a1 1 0 0 0 0-1.83Z" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/><path d="m22 17.65-9.17 4.16a2 2 0 0 1-1.66 0L2 17.65" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/><path d="m22 12.65-9.17 4.16a2 2 0 0 1-1.66 0L2 12.65" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/>',
    expand: '<polyline points="15 3 21 3 21 9" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/><polyline points="9 21 3 21 3 15" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/><line x1="21" x2="14" y1="3" y2="10" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/><line x1="3" x2="10" y1="21" y2="14" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/>',
    close: '<line x1="18" x2="6" y1="6" y2="18" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/><line x1="6" x2="18" y1="6" y2="18" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/>',
  };

  function makeSvg(name, size = 13) {
    const svg = document.createElementNS(SVG_NS, 'svg');
    svg.setAttribute('viewBox', '0 0 24 24');
    svg.setAttribute('width', String(size));
    svg.setAttribute('height', String(size));
    svg.style.display = 'block';
    svg.style.flexShrink = '0';
    svg.innerHTML = INLINE_ICONS[name] || INLINE_ICONS.undo;
    return svg;
  }

  // Parse computed rgb()/rgba() and compute readable ink contrast for ANY Messenger theme (pastel, dark, blue)
  function computeBubbleColors(pillEl) {
    let cur = pillEl;
    let r = 0, g = 0, b = 0, a = 0;
    for (let i = 0; i < 4 && cur; i++, cur = cur.parentElement) {
      const bg = getComputedStyle(cur).backgroundColor || '';
      const m = /rgba?\(\s*(\d+),\s*(\d+),\s*(\d+)(?:,\s*([\d.]+))?\s*\)/.exec(bg);
      if (m) {
        const alpha = m[4] !== undefined ? Number(m[4]) : 1;
        if (alpha > 0.25) {
          r = Number(m[1]);
          g = Number(m[2]);
          b = Number(m[3]);
          a = alpha;
          break;
        }
      }
    }
    const isLightSurface = a > 0.25
      ? (0.299 * r + 0.587 * g + 0.114 * b) / 255 > 0.56
      : !isFacebookDarkMode();

    return isLightSurface
      ? {
          fg: '#050505',
          muted: 'rgba(5, 5, 5, 0.58)',
          chipBg: 'rgba(5, 5, 5, 0.08)',
          chipHover: 'rgba(5, 5, 5, 0.14)',
          mediaBg: 'rgba(5, 5, 5, 0.06)',
          link: '#0866FF',
        }
      : {
          fg: '#E2E5E9',
          muted: 'rgba(226, 229, 233, 0.68)',
          chipBg: 'rgba(255, 255, 255, 0.10)',
          chipHover: 'rgba(255, 255, 255, 0.18)',
          mediaBg: 'rgba(255, 255, 255, 0.08)',
          link: '#5AA7FF',
        };
  }

  const INLINE_BUBBLE_CSS = `
    :host {
      display: block;
      font-family: system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI Historic", "Segoe UI", Helvetica, Arial, sans-serif;
      font-style: normal;
      font-size: 15px;
      line-height: 1.3333;
      color: var(--fg);
      max-width: 100%;
    }
    .wrap {
      display: flex;
      flex-direction: column;
      gap: 4px;
      min-width: 0;
    }
    .meta {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
      font-size: 11px;
      line-height: 14px;
      color: var(--muted);
      user-select: none;
    }
    .meta-left {
      display: inline-flex;
      align-items: center;
      gap: 4px;
      white-space: nowrap;
    }
    .actions {
      display: inline-flex;
      align-items: center;
      gap: 2px;
      opacity: 0;
      transition: opacity 0.14s ease;
    }
    .wrap:hover .actions,
    .wrap:focus-within .actions {
      opacity: 1;
    }
    .act-btn {
      appearance: none;
      border: 0;
      background: transparent;
      color: var(--muted);
      width: 22px;
      height: 22px;
      border-radius: 50%;
      display: inline-flex;
      align-items: center;
      justify-content: center;
      cursor: pointer;
      padding: 0;
      transition: background 0.12s, color 0.12s;
    }
    .act-btn:hover {
      background: var(--chip-hover);
      color: var(--fg);
    }
    .text {
      white-space: pre-wrap;
      word-break: break-word;
      user-select: text;
      font-weight: 400;
    }
    .media-list {
      display: flex;
      flex-direction: column;
      gap: 6px;
      margin-top: 2px;
    }
    .media-item {
      position: relative;
      border-radius: 12px;
      overflow: hidden;
      background: var(--media-bg);
      max-width: 260px;
    }
    .media-img {
      display: block;
      max-width: 100%;
      max-height: 240px;
      object-fit: contain;
      cursor: zoom-in;
    }
    .media-sticker {
      display: block;
      width: 112px;
      height: 112px;
      object-fit: contain;
      padding: 4px;
    }
    .media-video {
      display: block;
      width: 100%;
      max-height: 220px;
      background: #000;
    }
    .media-audio {
      display: block;
      width: 220px;
      max-width: 100%;
      height: 34px;
    }
    .file-row {
      display: flex;
      align-items: center;
      gap: 8px;
      padding: 7px 9px;
      font-size: 13px;
    }
    .file-meta {
      min-width: 0;
      flex: 1;
    }
    .file-name {
      font-weight: 600;
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
    }
    .file-sub {
      font-size: 11.5px;
      color: var(--muted);
    }
    .xma-box {
      padding: 7px 9px;
      font-size: 13px;
    }
    .xma-title {
      font-weight: 600;
      margin-bottom: 2px;
    }
    .xma-link {
      color: var(--link);
      text-decoration: none;
      font-size: 12px;
      word-break: break-all;
    }
    .xma-link:hover { text-decoration: underline; }
    .dl-pill {
      position: absolute;
      top: 6px;
      right: 6px;
      width: 28px;
      height: 28px;
      border-radius: 50%;
      background: rgba(24, 25, 26, 0.72);
      color: #fff;
      border: 0;
      display: inline-flex;
      align-items: center;
      justify-content: center;
      cursor: pointer;
      opacity: 0;
      transition: opacity 0.14s ease, background 0.12s;
    }
    .media-item:hover .dl-pill { opacity: 1; }
    .dl-pill:hover { background: rgba(24, 25, 26, 0.92); }
    .loading {
      padding: 7px 9px;
      font-size: 12px;
      color: var(--muted);
    }
  `;

  function hasRenderableAttachment(att) {
    if (!att) return false;
    if (att.category === 'xma' || Number(att.attachmentType) === 7) {
      return Boolean(att.blobKey || att.previewBlobKey || att.titleText || att.subtitleText || att.actionUrl);
    }
    return true;
  }

  async function renderRecoveredCard(anchor, rowMeta, record) {
    if (!anchor || !anchor.isConnected || !record) return;
    const { message, attachments = [] } = record;
    const visibleAtts = attachments.filter(hasRenderableAttachment);
    const hasText = Boolean(message.text && message.text.trim().length > 0);
    const hasAtts = visibleAtts.length > 0;
    // Leave pre-install unsent messages completely untouched
    if (!hasText && !hasAtts) return;

    // Strict global dedup: max 1 in-place edit per messageId
    if (document.querySelector(`.fbus-inline-host[data-fbus-mid="${CSS.escape(message.messageId)}"]`)) {
      return;
    }

    const isPill = anchor.getAttribute('data-fbus-pill') === '1';
    const colors = computeBubbleColors(anchor);

    // React-safe in-place replacement: hide React's tombstone child node(s) via CSS only (NEVER remove!)
    if (isPill) {
      for (const child of Array.from(anchor.children)) {
        if (!child.classList.contains('fbus-inline-host')) {
          child.style.setProperty('display', 'none', 'important');
          child.setAttribute('data-fbus-orig-hidden', '1');
        }
      }
      anchor.style.setProperty('font-style', 'normal', 'important');
      anchor.setAttribute('data-fbus-edited', '1');
    }

    const host = document.createElement('span');
    host.className = 'fbus-inline-host';
    host.setAttribute('data-fbus-mid', message.messageId);
    host.style.setProperty('--fg', colors.fg);
    host.style.setProperty('--muted', colors.muted);
    host.style.setProperty('--chip-bg', colors.chipBg);
    host.style.setProperty('--chip-hover', colors.chipHover);
    host.style.setProperty('--media-bg', colors.mediaBg);
    host.style.setProperty('--link', colors.link);

    const shadow = host.attachShadow({ mode: 'open' });
    const urls = new Set();
    mountedCards.set(host, urls);

    const styleEl = document.createElement('style');
    styleEl.textContent = INLINE_BUBBLE_CSS;
    shadow.appendChild(styleEl);

    const wrap = document.createElement('div');
    wrap.className = 'wrap';

    // Compact subtle caption + hover-only SVG actions
    const meta = document.createElement('div');
    meta.className = 'meta';

    const metaLeft = document.createElement('span');
    metaLeft.className = 'meta-left';
    metaLeft.appendChild(makeSvg('undo', 11));
    const label = document.createElement('span');
    const timeStr = fmtTime(message.unsentTimestampMs || message.timestampMs);
    label.textContent = timeStr ? `Đã thu hồi · ${timeStr}` : 'Đã thu hồi';
    metaLeft.appendChild(label);
    meta.appendChild(metaLeft);

    const actions = document.createElement('span');
    actions.className = 'actions';

    if (hasText) {
      const copyBtn = document.createElement('button');
      copyBtn.className = 'act-btn';
      copyBtn.title = 'Sao chép nội dung';
      copyBtn.appendChild(makeSvg('copy', 12));
      copyBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        e.preventDefault();
        navigator.clipboard?.writeText(message.text).then(() => {
          copyBtn.replaceChildren(makeSvg('check', 12));
          setTimeout(() => copyBtn.replaceChildren(makeSvg('copy', 12)), 1400);
        }).catch(() => {});
      });
      actions.appendChild(copyBtn);
    }

    const vaultBtn = document.createElement('button');
    vaultBtn.className = 'act-btn';
    vaultBtn.title = 'Mở trong Vault';
    vaultBtn.appendChild(makeSvg('vault', 12));
    vaultBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      e.preventDefault();
      sendBg({ type: 'OPEN_VAULT', threadKey: message.threadKey, messageId: message.messageId });
    });
    actions.appendChild(vaultBtn);
    meta.appendChild(actions);
    wrap.appendChild(meta);

    if (hasText) {
      const textEl = document.createElement('div');
      textEl.className = 'text';
      textEl.textContent = message.text;
      wrap.appendChild(textEl);
    }

    if (hasAtts) {
      const mediaList = document.createElement('div');
      mediaList.className = 'media-list';
      wrap.appendChild(mediaList);
      for (const att of visibleAtts) {
        const box = document.createElement('div');
        box.className = 'media-item';
        mediaList.appendChild(box);
        renderAttachmentInto(box, att, urls).catch(() => {});
      }
    }

    shadow.appendChild(wrap);
    anchor.appendChild(host);
  }

  function getAttachmentFallbackUrl(att) {
    if (!att || typeof att !== 'object') return '';
    const list = att.category === 'xma'
      ? [att.actionUrl, att.previewUrl, att.imageUrl, att.previewUrlFallback]
      : [att.playableUrl, att.playableUrlFallback, att.previewUrl, att.previewUrlFallback, att.imageUrl, att.actionUrl];
    for (const u of list) {
      if (typeof u === 'string' && /^https?:\/\//i.test(u.trim())) return u.trim();
    }
    return '';
  }

  function appendFallbackFileRow(box, att, cat, fallbackUrl) {
    const row = document.createElement('div');
    row.className = 'file-row';
    const meta = document.createElement('div');
    meta.className = 'file-meta';
    const nm = document.createElement('div');
    nm.className = 'file-name';
    nm.textContent = att.filename || `[${cat.toUpperCase()}]`;
    const sub = document.createElement('div');
    sub.className = 'file-sub';
    sub.textContent =
      att.blobStatus === 'skipped_large'
        ? `Vượt quá giới hạn tải tự động (${fmtBytes(att.filesize)})`
        : `Chưa có bản lưu cục bộ ${fmtBytes(att.filesize) ? `(${fmtBytes(att.filesize)})` : ''}`;
    meta.appendChild(nm);
    meta.appendChild(sub);
    if (fallbackUrl) {
      const a = document.createElement('a');
      a.className = 'xma-link';
      a.href = fallbackUrl;
      a.target = '_blank';
      a.rel = 'noopener noreferrer';
      a.textContent = 'Mở / tải từ URL gốc ↗';
      meta.appendChild(a);
    }
    row.appendChild(meta);
    box.appendChild(row);
  }

  async function renderAttachmentInto(box, att, urls) {
    const cat = att.category || 'other';
    const fallbackUrl = getAttachmentFallbackUrl(att);

    if (cat === 'xma') {
      let xmaImgShown = false;
      const xmaBlobKey = att.blobKey || att.previewBlobKey;
      if (xmaBlobKey) {
        const res = await fetchBlobFromBg(xmaBlobKey);
        if (res?.blob) {
          const u = URL.createObjectURL(res.blob);
          urls.add(u);
          const img = document.createElement('img');
          img.className = 'media-img';
          img.src = u;
          box.appendChild(img);
          xmaImgShown = true;
        }
      }
      if (!xmaImgShown) {
        const xmaRemote = [att.previewUrl, att.imageUrl, att.previewUrlFallback].find((u) => typeof u === 'string' && /^https?:\/\//i.test(u));
        if (xmaRemote) {
          const img = document.createElement('img');
          img.className = 'media-img';
          img.src = xmaRemote;
          img.onerror = () => img.remove();
          box.appendChild(img);
        }
      }
      const xma = document.createElement('div');
      xma.className = 'xma-box';
      if (att.titleText) {
        const t = document.createElement('div');
        t.className = 'xma-title';
        t.textContent = att.titleText;
        xma.appendChild(t);
      }
      if (att.subtitleText) {
        const s = document.createElement('div');
        s.className = 'file-sub';
        s.textContent = att.subtitleText;
        xma.appendChild(s);
      }
      if (att.actionUrl && /^https?:\/\//i.test(att.actionUrl)) {
        const a = document.createElement('a');
        a.className = 'xma-link';
        a.href = att.actionUrl;
        a.target = '_blank';
        a.rel = 'noopener noreferrer';
        a.textContent = att.actionUrl;
        xma.appendChild(a);
      }
      box.appendChild(xma);
      return;
    }

    if (!att.blobKey) {
      // Fallback 1: direct remote URL rendering when local blob wasn't cached yet
      if (fallbackUrl && (cat === 'image' || cat === 'gif' || cat === 'sticker')) {
        const img = document.createElement('img');
        img.className = cat === 'sticker' ? 'media-sticker' : 'media-img';
        img.src = fallbackUrl;
        img.alt = att.filename || cat;
        img.addEventListener('click', () => window.open(fallbackUrl, '_blank', 'noopener,noreferrer'));
        img.onerror = () => {
          img.remove();
          appendFallbackFileRow(box, att, cat, fallbackUrl);
        };
        box.appendChild(img);
        return;
      }
      if (fallbackUrl && cat === 'video') {
        const video = document.createElement('video');
        video.className = 'media-video';
        video.src = fallbackUrl;
        video.controls = true;
        video.preload = 'metadata';
        video.playsInline = true;
        video.onerror = () => {
          video.remove();
          appendFallbackFileRow(box, att, cat, fallbackUrl);
        };
        box.appendChild(video);
        return;
      }
      if (fallbackUrl && cat === 'audio') {
        const audio = document.createElement('audio');
        audio.className = 'media-audio';
        audio.src = fallbackUrl;
        audio.controls = true;
        audio.onerror = () => {
          audio.remove();
          appendFallbackFileRow(box, att, cat, fallbackUrl);
        };
        box.appendChild(audio);
        return;
      }

      // Fallback 2: preview thumbnail + metadata + clickable original URL link if available
      if (att.previewBlobKey) {
        const prev = await fetchBlobFromBg(att.previewBlobKey);
        if (prev?.blob) {
          const u = URL.createObjectURL(prev.blob);
          urls.add(u);
          const img = document.createElement('img');
          img.className = 'media-img';
          img.src = u;
          box.appendChild(img);
        }
      }
      appendFallbackFileRow(box, att, cat, fallbackUrl);
      return;
    }

    const loading = document.createElement('div');
    loading.className = 'loading';
    loading.textContent = `Đang tải ${cat}...`;
    box.appendChild(loading);

    const res = await fetchBlobFromBg(att.blobKey);
    loading.remove();
    if (!res?.blob) {
      const err = document.createElement('div');
      err.className = 'loading';
      err.textContent = `Không đọc được tệp đã lưu (${att.filename || cat})`;
      box.appendChild(err);
      return;
    }

    const objUrl = URL.createObjectURL(res.blob);
    urls.add(objUrl);

    if (cat === 'sticker') {
      const img = document.createElement('img');
      img.className = 'media-sticker';
      img.src = objUrl;
      img.alt = 'Sticker';
      box.appendChild(img);
    } else if (cat === 'image' || cat === 'gif') {
      const img = document.createElement('img');
      img.className = 'media-img';
      img.src = objUrl;
      img.alt = att.filename || cat;
      img.addEventListener('click', () => window.open(objUrl, '_blank'));
      box.appendChild(img);

      const dl = document.createElement('button');
      dl.className = 'dl-pill';
      dl.title = 'Tải xuống';
      dl.appendChild(makeSvg('download', 14));
      dl.addEventListener('click', (e) => {
        e.stopPropagation();
        triggerDownload(res.blob, att.filename, res.mimeType);
      });
      box.appendChild(dl);
    } else if (cat === 'video') {
      const video = document.createElement('video');
      video.className = 'media-video';
      video.src = objUrl;
      video.controls = true;
      video.preload = 'metadata';
      video.playsInline = true;
      box.appendChild(video);

      const dl = document.createElement('button');
      dl.className = 'dl-pill';
      dl.title = `Tải video (${fmtBytes(res.blob.size)})`;
      dl.appendChild(makeSvg('download', 14));
      dl.addEventListener('click', (e) => {
        e.stopPropagation();
        triggerDownload(res.blob, att.filename || 'video.mp4', res.mimeType);
      });
      box.appendChild(dl);
    } else if (cat === 'audio') {
      const wrap = document.createElement('div');
      wrap.style.padding = '8px 10px';
      const audio = document.createElement('audio');
      audio.className = 'media-audio';
      audio.src = objUrl;
      audio.controls = true;
      wrap.appendChild(audio);

      const subRow = document.createElement('div');
      subRow.className = 'file-row';
      subRow.style.padding = '4px 0 0';
      const sub = document.createElement('span');
      sub.className = 'file-sub';
      sub.style.display = 'inline-flex';
      sub.style.alignItems = 'center';
      sub.style.gap = '4px';
      sub.appendChild(makeSvg('audio', 12));
      const subTxt = document.createElement('span');
      subTxt.textContent = `Ghi âm${att.playableDurationMs ? ` · ${fmtDuration(att.playableDurationMs)}` : ''} · ${fmtBytes(res.blob.size)}`;
      sub.appendChild(subTxt);

      const dl = document.createElement('button');
      dl.className = 'act-btn';
      dl.title = 'Tải audio';
      dl.appendChild(makeSvg('download', 14));
      dl.addEventListener('click', (e) => {
        e.stopPropagation();
        triggerDownload(res.blob, att.filename || 'audio.mp4', res.mimeType);
      });
      subRow.appendChild(sub);
      subRow.appendChild(dl);
      wrap.appendChild(subRow);
      box.appendChild(wrap);
    } else {
      const row = document.createElement('div');
      row.className = 'file-row';
      row.appendChild(makeSvg('file', 18));
      const meta = document.createElement('div');
      meta.className = 'file-meta';
      const nm = document.createElement('div');
      nm.className = 'file-name';
      nm.textContent = att.filename || 'Tệp đính kèm';
      const sub = document.createElement('div');
      sub.className = 'file-sub';
      sub.textContent = `${fmtBytes(res.blob.size)} · ${res.mimeType || att.mimeType || 'file'}`;
      meta.appendChild(nm);
      meta.appendChild(sub);

      const dl = document.createElement('button');
      dl.className = 'act-btn';
      dl.title = 'Tải tệp';
      dl.appendChild(makeSvg('download', 15));
      dl.addEventListener('click', (e) => {
        e.stopPropagation();
        triggerDownload(res.blob, att.filename, res.mimeType);
      });
      row.appendChild(meta);
      row.appendChild(dl);
      box.appendChild(row);
    }
  }

  async function handleUnsentRows(rows) {
    if (!cachedSettings.enabled || !cachedSettings.showInlineRecovered) return;
    if (!rows || !rows.length) return;
    const ids = rows.map((r) => r.messageId).filter(Boolean);
    if (!ids.length) return;

    const records = await sendBg({ type: 'LOOKUP_MESSAGES', messageIds: ids });
    if (!records) return;

    for (const r of rows) {
      const rec = records[r.messageId];
      if (!rec) continue;
      const anchor = document.querySelector(`[data-fbus-slot="${CSS.escape(r.slotId)}"]`);
      if (anchor) {
        renderRecoveredCard(anchor, r, rec).catch(() => {});
      }
    }
  }

  // ============================================================================
  // Facebook & Instagram Native Media Downloader
  //  - Voice: 0ms cloned [role="menuitem"] + E2EE MWAudioPlayer decryption
  //  - Story: 0ms solid white button in top-right Story bar + tooltip
  //  - Photo Viewer: 0ms native 40x40 circular button in [🔍+ 🔍- 🏷️ ⤢] toolbar
  //  - Feed / Posts / Comments / Reels: ZERO DOM-mutation Shadow DOM Floating Pill!
  // ============================================================================

  const DL_STYLE_ID = 'fbus-native-dl-style';
  function ensureDownloadStyles() {
    if (document.getElementById(DL_STYLE_ID) || !document.head) return;
    const style = document.createElement('style');
    style.id = DL_STYLE_ID;
    style.textContent = `
      .fbus-story-dl-btn {
        position: relative;
        width: 28px;
        height: 28px;
        border-radius: 50%;
        border: 0;
        background: transparent;
        color: #FFFFFF;
        display: inline-flex;
        align-items: center;
        justify-content: center;
        cursor: pointer;
        padding: 0;
        margin-right: 10px;
        align-self: center;
        flex-shrink: 0;
        pointer-events: auto;
        filter: drop-shadow(0 1px 2px rgba(0, 0, 0, 0.45));
        transition: opacity 120ms ease, transform 110ms cubic-bezier(0.23, 1, 0.32, 1);
      }
      .fbus-story-dl-btn:hover { opacity: 0.85; }
      .fbus-story-dl-btn:active { transform: scale(0.92); }

      /* Native Facebook Photo Viewer top-right toolbar button (matches 🔍+ 🔍- 🏷️ ⤢ 1:1!) */
      .fbus-pv-dl-btn {
        position: relative;
        width: 40px;
        height: 40px;
        border-radius: 50%;
        border: 0;
        background: rgba(255, 255, 255, 0.10);
        color: #E4E6EB;
        display: inline-flex;
        align-items: center;
        justify-content: center;
        cursor: pointer;
        padding: 0;
        margin-right: 8px;
        align-self: center;
        flex-shrink: 0;
        pointer-events: auto;
        transition: background-color 130ms ease, transform 110ms cubic-bezier(0.23, 1, 0.32, 1), color 130ms ease;
      }
      .fbus-pv-dl-btn:hover {
        background: rgba(255, 255, 255, 0.22);
        color: #FFFFFF;
      }
      .fbus-pv-dl-btn:active { transform: scale(0.94); }
      .fbus-pv-dl-btn.done { color: #3FBB46; }

      /* Crisp Facebook/Instagram-style hover tooltip for toolbar & story buttons */
      .fbus-story-dl-btn[data-tip]::after,
      .fbus-pv-dl-btn[data-tip]::after {
        content: attr(data-tip);
        position: absolute;
        top: calc(100% + 8px);
        left: 50%;
        transform: translateX(-50%) translateY(-2px) scale(0.96);
        background: #E4E6EB;
        color: #1C1E21;
        font-family: "Segoe UI Historic", "Segoe UI", system-ui, -apple-system, Helvetica, Arial, sans-serif;
        font-size: 12.5px;
        font-weight: 600;
        line-height: 16px;
        padding: 6px 10px;
        border-radius: 8px;
        white-space: nowrap;
        pointer-events: none;
        opacity: 0;
        box-shadow: 0 4px 12px rgba(0, 0, 0, 0.32);
        z-index: 9999;
        transition: opacity 120ms cubic-bezier(0.23, 1, 0.32, 1) 140ms, transform 120ms cubic-bezier(0.23, 1, 0.32, 1) 140ms;
      }
      .fbus-story-dl-btn[data-tip]:hover::after,
      .fbus-pv-dl-btn[data-tip]:hover::after {
        opacity: 1;
        transform: translateX(-50%) translateY(0) scale(1);
      }

      .fbus-voice-menuitem {
        cursor: pointer !important;
        border-radius: 6px !important;
        overflow: hidden;
        transition: background-color 110ms ease;
      }
      .fbus-voice-menuitem:hover {
        background-color: rgba(255, 255, 255, 0.10) !important;
      }
      html.__fb-light-mode .fbus-voice-menuitem:hover {
        background-color: rgba(0, 0, 0, 0.05) !important;
      }
    `;
    document.head.appendChild(style);
  }

  async function flashDownloadButton(btn, actionFn) {
    if (!btn || btn.classList.contains('busy')) return;
    btn.classList.add('busy');
    const isIgBtn = IS_INSTAGRAM || btn.classList.contains('fbus-ig-action-btn');
    const dlIconName = isIgBtn ? 'downloadIg' : 'download';
    const iconSize = btn.classList.contains('fbus-ig-action-btn')
      ? 24
      : (btn.classList.contains('fbus-story-dl-btn')
        ? (IS_INSTAGRAM ? 19 : 21)
        : (btn.classList.contains('fbus-pv-dl-btn') ? 20 : 16));
    try {
      const ok = await actionFn();
      if (ok) {
        btn.classList.add('done');
        btn.replaceChildren(makeSvg('check', iconSize));
        setTimeout(() => {
          btn.classList.remove('done');
          btn.replaceChildren(makeSvg(dlIconName, iconSize));
          btn.classList.remove('busy');
        }, 1600);
        return;
      }
    } catch {}
    btn.classList.remove('busy');
  }

  async function detectAudioExtFromBlob(blob, mimeHint, fallbackExt) {
    try {
      const bytes = new Uint8Array(await blob.slice(0, 12).arrayBuffer());
      if (bytes.length >= 4) {
        const s4 = String.fromCharCode(bytes[0], bytes[1], bytes[2], bytes[3]);
        if (s4 === 'OggS') return 'ogg';
        if (s4 === 'RIFF') return 'wav';
        if (s4.startsWith('ID3') || (bytes[0] === 0xff && (bytes[1] & 0xe0) === 0xe0)) return 'mp3';
        if (bytes[0] === 0x1a && bytes[1] === 0x45 && bytes[2] === 0xdf && bytes[3] === 0xa3) return 'webm';
      }
      if (bytes.length >= 8 && String.fromCharCode(bytes[4], bytes[5], bytes[6], bytes[7]) === 'ftyp') {
        return 'm4a';
      }
    } catch {}
    return audioExtFromMime(blob.type || mimeHint) || fallbackExt;
  }

  function extFromMimeGeneric(mime, fallbackExt) {
    const m = String(mime || '').toLowerCase();
    if (m.includes('png')) return 'png';
    if (m.includes('webp')) return 'webp';
    if (m.includes('gif')) return 'gif';
    if (m.includes('jpeg') || m.includes('jpg')) return 'jpg';
    if (m.includes('video/mp4')) return 'mp4';
    if (m.includes('video/webm')) return 'webm';
    if (m.includes('audio/')) return audioExtFromMime(m);
    return fallbackExt || 'jpg';
  }

  async function downloadRemoteMedia(url, baseName, fallbackExt, mimeHint = '') {
    if (!url) return false;
    const isLocalUrl = url.startsWith('blob:') || url.startsWith('data:');

    if (!isLocalUrl) {
      const res = await sendBg({
        type: 'DOWNLOAD_MEDIA_URL',
        url,
        baseName,
        fallbackExt,
        mimeHint,
      });
      if (res && res.downloadId) return true;
    }

    // Direct blob/data download OR automatic fallback if chrome.downloads was unavailable
    try {
      const resp = await fetch(url);
      if (!resp.ok) return false;
      const blob = await resp.blob();
      const isAudio = fallbackExt === 'm4a' || fallbackExt === 'ogg' || fallbackExt === 'mp3';
      const ext = isAudio
        ? await detectAudioExtFromBlob(blob, mimeHint, fallbackExt)
        : extFromMimeGeneric(blob.type || mimeHint, fallbackExt);
      const finalName = /\.[a-z0-9]{2,5}$/i.test(baseName) ? baseName : `${baseName}.${ext}`;
      triggerDownload(blob, finalName, blob.type || mimeHint);
      return true;
    } catch {
      return false;
    }
  }

  const voiceResolveWaiters = new Map(); // reqId -> resolve({ url, mimeType })
  function resolveVoiceUrlViaMain(fbid) {
    if (!fbid) return Promise.resolve(null);
    const reqId = `vr_${++reqSeq}`;
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        voiceResolveWaiters.delete(reqId);
        resolve(null);
      }, 8000);
      voiceResolveWaiters.set(reqId, (data) => {
        clearTimeout(timer);
        resolve(data);
      });
      window.postMessage({ source: MSG_SRC_ISO, type: 'RESOLVE_VOICE_URL', reqId, fbid }, '*');
    });
  }

  function audioExtFromMime(mime) {
    const m = String(mime || '').toLowerCase();
    if (m.includes('ogg') || m.includes('opus')) return 'ogg';
    if (m.includes('mpeg') || m.includes('mp3')) return 'mp3';
    if (m.includes('wav')) return 'wav';
    if (m.includes('webm')) return 'webm';
    if (m.includes('aac')) return 'aac';
    return 'm4a';
  }

  function fmtCompactDate(ts = Date.now()) {
    const d = new Date(ts);
    const pad = (n) => String(n).padStart(2, '0');
    return `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}`;
  }

  function cleanAuthorSlug(raw) {
    if (!raw || typeof raw !== 'string') return '';
    return raw
      .normalize('NFC')
      .replace(/[\r\n\t]+/g, ' ')
      .replace(/[<>:"/\\|?*\u0000-\u001f]+/g, '')
      .replace(/\s+/g, '_')
      .replace(/^[_.-]+|[_.-]+$/g, '')
      .slice(0, 32);
  }

  function buildReadableBaseName(prefix, author, fallbackLabel = '') {
    const slug = cleanAuthorSlug(author) || cleanAuthorSlug(fallbackLabel);
    const stamp = fmtCompactDate();
    return slug ? `${prefix}_${slug}_${stamp}` : `${prefix}_${stamp}`;
  }

  const FB_UI_NON_AUTHOR_RE = /^(Tìm bạn bè|Bạn bè|Trang chủ|Bảng feed|Kỷ niệm|Đã lưu|Nhóm|Video|Reels|Marketplace|Chơi game|Chiến dịch|Tin|Stories|Xem thêm|Ẩn bớt|Bình luận|Chia sẻ|Thích|Trả lời|Theo dõi|Đang theo dõi|Hủy theo dõi|Nhắn tin|Gửi|Ảnh này nằm trong|Tác giả|Fan cứng|Người đóng góp hàng đầu|Quản trị viên|Người kiểm duyệt|Được tài trợ|Sponsored|Follow|Following|Like|Reply|Comment|Share|See more|Home|Friends|Groups|Saved|Memories|Feeds|Author|Top fan|Admin|Moderator)$/i;
  const FB_NON_PROFILE_HREF_RE = /^\/?(friends|watch|marketplace|gaming|bookmarks|notifications|messages|stories|hashtag|events|saved|memories|feeds|reels\/?$|groups\/feed|photo|photos|reel\/|videos\/|sharer|l\.php)/i;

  function parseFacebookCommentAriaAuthor(aria) {
    if (!aria || typeof aria !== 'string') return '';
    // Vietnamese: "Bình luận của Nguyễn Văn A 2 giờ trước", "Phản hồi của Trần B vừa xong"
    // English: "Comment by John Doe 2 hours ago", "Reply by Jane Smith an hour ago"
    const m = /^(?:Bình luận của|Phản hồi của|Comment by|Reply by)\s+(.+)$/i.exec(aria.trim());
    if (!m) return '';
    let name = m[1]
      .replace(/\s+(?:vào\s+lúc\s+|khoảng\s+|about\s+)?(?:\d+\s*(?:giây|phút|giờ|ngày|tuần|tháng|năm|s|m|h|d|w|y|seconds?|minutes?|hours?|days?|weeks?|months?|years?)\s*(?:trước|ago)?|vừa xong|just now|hôm qua|yesterday|an?\s+(?:minute|hour|day|week|month|year)\s+ago).*$/i, '')
      .replace(/\s+dưới\s+bình\s+luận\s+của.*$/i, '')
      .replace(/\s+to\s+.*?'s\s+comment.*$/i, '')
      .trim();
    if (name.length >= 2 && name.length <= 48 && !FB_UI_NON_AUTHOR_RE.test(name)) {
      return name;
    }
    return '';
  }

  function extractAuthorFromScope(el) {
    if (!el) return '';
    if (IS_INSTAGRAM) {
      const scope = el.closest?.('article, [role="dialog"], section') || document;
      // 1. Header username link inside article/dialog
      const headerLink = scope.querySelector('header a[href^="/"], a[role="link"][href^="/"]');
      if (headerLink) {
        const txt = (headerLink.textContent || '').trim();
        if (txt && txt.length <= 35 && !/^(Xem thêm|More|Theo dõi|Follow|Thích|Like)$/i.test(txt)) {
          return txt;
        }
        const m = /^\/([a-zA-Z0-9._]{2,30})\/?/.exec(headerLink.getAttribute('href') || '');
        if (m && !/^(p|reel|reels|stories|explore|direct)$/i.test(m[1])) return m[1];
      }
      // 2. Active story or profile URL fallback
      const pathM = /^\/(?:stories\/)?([a-zA-Z0-9._]{2,30})\b/.exec(location.pathname);
      if (pathM && !/^(p|reel|reels|stories|explore|direct|highlights)$/i.test(pathM[1])) return pathM[1];
      return '';
    }

    // Facebook: NEVER fall back to document (would grab sidebar nav like "Tìm bạn bè"!).
    // 1. Check nearest enclosing comment/post [role="article"] aria-label first (100% accurate for comments!)
    const article = el.closest?.('[role="article"]');
    if (article) {
      const fromAria = parseFacebookCommentAriaAuthor(article.getAttribute('aria-label') || '');
      if (fromAria) return fromAria;
    }

    // 2. Search profile links strictly inside nearest article / dialog / main (or explicit complementary Photo Viewer panel)
    const isExplicitComplementary = el.getAttribute?.('role') === 'complementary';
    const scope = article || (isExplicitComplementary ? el : el.closest?.('[role="dialog"], [role="main"]'));
    if (!scope) return '';
    const candidates = scope.querySelectorAll('h2 a[href], h3 a[href], h4 a[href], strong a[href], a[role="link"][href]');
    for (const c of candidates) {
      if (c.closest('[role="navigation"], [role="banner"]')) continue;
      if (!isExplicitComplementary && c.closest('[role="complementary"]')) continue;
      const href = (c.getAttribute('href') || '').replace(/^https?:\/\/[^/]+/, '');
      if (!href || href === '#' || FB_NON_PROFILE_HREF_RE.test(href)) continue;
      const txt = (c.textContent || '').trim();
      if (txt.length >= 2 && txt.length <= 42 && !FB_UI_NON_AUTHOR_RE.test(txt) && !/^\d+[,.]?\d*\s*[KkMm]?$/.test(txt)) {
        return txt;
      }
    }
    return '';
  }

  function extractActiveMessengerChatName() {
    const h = document.querySelector('[role="main"] h1, [role="main"] h2, [role="banner"] h2, [aria-label*="Cuộc trò chuyện"] h2');
    const txt = (h?.textContent || '').trim();
    return txt && txt.length <= 42 ? txt : '';
  }

  async function downloadVoiceFromElement(voiceEl) {
    if (!voiceEl) return false;
    const fbid = voiceEl.getAttribute('data-fbus-voice-fbid') || '';
    const url = voiceEl.getAttribute('data-fbus-voice-url') || '';
    const mime = voiceEl.getAttribute('data-fbus-voice-mime') || 'audio/mp4';
    const rawName = voiceEl.getAttribute('data-fbus-voice-name') || '';
    const chatAuthor = extractActiveMessengerChatName();
    // Avoid ugly random hashes like "audioclip-179623..." or "mv9P_NKkF..." -> always prefer readable chat name + date!
    const isReadableOrig = rawName && !/^(audioclip[-_]\d+|mv[A-Za-z0-9_-]{12,})/i.test(rawName);
    const fname = isReadableOrig
      ? rawName
      : buildReadableBaseName(IS_INSTAGRAM ? 'ig_voice' : 'fb_voice', chatAuthor);

    // 1. Direct Cloud/URL download
    if (url && /^https?:\/\//i.test(url)) {
      return downloadRemoteMedia(url, fname, audioExtFromMime(mime), mime);
    }
    // 2. Check live <audio> tag inside the voice bubble (E2EE blob: URL)
    const audioTag = voiceEl.querySelector('audio[src]') || voiceEl.closest('[role="row"], [role="log"]')?.querySelector('audio[src^="blob:"]');
    if (audioTag?.src) {
      return downloadRemoteMedia(audioTag.src, fname, audioExtFromMime(mime), mime);
    }
    // 3. Decrypt on-demand via MWAudioPlayer.getPlayableUrl(attachment) in MAIN world (works for E2EE even before clicking Play!)
    if (fbid) {
      const resolved = await resolveVoiceUrlViaMain(fbid);
      if (resolved?.url) {
        const finalMime = resolved.mimeType || mime;
        return downloadRemoteMedia(resolved.url, fname, audioExtFromMime(finalMime), finalMime);
      }
    }
    // 4. Fallback: read cached E2EE audio Blob from our extension IndexedDB
    if (fbid) {
      const rec = await fetchBlobFromBg(`att:${fbid}`);
      if (rec?.blob) {
        const ext = audioExtFromMime(rec.mimeType || mime);
        triggerDownload(rec.blob, fname.includes('.') ? fname : `${fname}.${ext}`, rec.mimeType || mime);
        return true;
      }
    }
    return false;
  }

  // Track clicks on Messenger's `⋮` ("Hành động khác") button next to a voice message to inject "Tải xuống âm thanh" into [role="menu"] at 0ms!
  let lastVoiceMenuCtx = null; // { voiceEl, rowEl, ts }

  function findVoiceInRow(rowEl) {
    if (!rowEl) return null;
    return rowEl.querySelector('[data-fbus-voice-fbid]');
  }

  function looksLikeVoiceRow(rowEl) {
    if (!rowEl) return false;
    if (rowEl.querySelector('[data-fbus-voice-fbid], audio')) return true;
    const playBtn = rowEl.querySelector('[role="button"][aria-label], button[aria-label]');
    if (playBtn) {
      const lbl = playBtn.getAttribute('aria-label') || '';
      if (/Phát|Tạm dừng|Play|Pause|audio|thoại|voice/i.test(lbl)) return true;
    }
    return false;
  }

  document.addEventListener('pointerdown', (ev) => {
    if (!cachedSettings.showMediaDownloadButtons) return;
    const target = ev.target;
    if (!(target instanceof Element)) return;
    const btn = target.closest('[role="button"], button');
    if (!btn) return;
    const label = btn.getAttribute('aria-label') || '';
    if (!/Hành động khác|More|Xem thêm/i.test(label)) return;

    // Walk up within the same message row to check if this row contains a voice clip
    let cur = btn.parentElement;
    for (let i = 0; i < 10 && cur; i++, cur = cur.parentElement) {
      if (cur.getAttribute('role') === 'log') break;
      const voiceEl = findVoiceInRow(cur);
      if (voiceEl || looksLikeVoiceRow(cur)) {
        lastVoiceMenuCtx = { voiceEl, rowEl: cur, ts: Date.now() };
        if (!voiceEl) {
          window.postMessage({ source: MSG_SRC_ISO, type: 'RESCAN_DOM' }, '*');
        }
        injectVoiceMenuItemIfOpen();
        return;
      }
    }
  }, true);

  function cloneNativeMenuItem(refItem, labelText) {
    // Clone Facebook's exact sibling [role="menuitem"] so font, color, padding,
    // border-radius & spacing are 100% indistinguishable from native items!
    const clone = refItem.cloneNode(true);
    clone.removeAttribute('id');
    clone.classList.add('fbus-voice-menuitem');
    clone.style.removeProperty('background-color');

    // Copy exact border-radius from Facebook's native hover overlay inside refItem (defaults to 6px)
    const origOverlay = refItem.querySelector('[data-visualcompletion="ignore"]');
    if (origOverlay) {
      const r = getComputedStyle(origOverlay).borderTopLeftRadius;
      if (r && parseFloat(r) > 0) {
        clone.style.setProperty('border-radius', r, 'important');
      }
    }
    // Hide cloned React hover overlay so only our rounded :hover highlight paints cleanly
    clone.querySelectorAll('[data-visualcompletion="ignore"]').forEach((el) => {
      el.style.display = 'none';
    });

    // Replace the leaf text node with our exact label (keeps FB's exact <span> typography & #E4E6EB/#050505 color)
    const walker = document.createTreeWalker(clone, NodeFilter.SHOW_TEXT);
    let replaced = false;
    while (walker.nextNode()) {
      const node = walker.currentNode;
      if (node.nodeValue && node.nodeValue.trim().length > 0) {
        if (!replaced) {
          node.nodeValue = labelText;
          replaced = true;
        } else {
          node.nodeValue = '';
        }
      }
    }
    if (!replaced) clone.textContent = labelText;
    return clone;
  }

  function injectVoiceMenuItemIfOpen(rootNode = document) {
    if (!lastVoiceMenuCtx || Date.now() - lastVoiceMenuCtx.ts > 2500) return;
    const ctx = lastVoiceMenuCtx;
    if (ctx.rowEl && !ctx.rowEl.isConnected) return;

    const menus = [];
    if (rootNode instanceof Element && rootNode.getAttribute('role') === 'menu') {
      menus.push(rootNode);
    }
    if (rootNode && rootNode.querySelectorAll) {
      menus.push(...rootNode.querySelectorAll('[role="menu"]'));
    }

    for (const menu of menus) {
      if (menu.querySelector('.fbus-voice-menuitem')) continue;

      const txt = menu.textContent || '';
      if (!/Gỡ|Chuyển tiếp|Ghim|Báo cáo|Thu hồi|Remove|Unsend|Forward|Pin|Report/i.test(txt)) continue;

      const items = menu.querySelectorAll('[role="menuitem"]');
      const refItem = items[items.length - 1];
      if (!refItem || !refItem.parentElement) continue;

      ensureDownloadStyles();
      const itemBtn = cloneNativeMenuItem(refItem, 'Tải xuống âm thanh');
      itemBtn.addEventListener('click', (e) => {
        e.preventDefault();
        e.stopPropagation();
        const voiceEl = ctx.voiceEl?.isConnected ? ctx.voiceEl : findVoiceInRow(ctx.rowEl);
        if (voiceEl) {
          downloadVoiceFromElement(voiceEl).catch(() => {});
        } else {
          // Fallback: trigger fiber scan and retry once
          window.postMessage({ source: MSG_SRC_ISO, type: 'RESCAN_DOM' }, '*');
          setTimeout(() => {
            const v = findVoiceInRow(ctx.rowEl);
            if (v) downloadVoiceFromElement(v).catch(() => {});
          }, 120);
        }
        document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
      });
      refItem.parentElement.appendChild(itemBtn);
      lastVoiceMenuCtx = null;
      return;
    }
  }

  // --- Story Download Button (in the top-right 🔊 ⏸ ••• Story control bar for FB & IG!) ---
  function getActiveStoryAuthor(storyRoot) {
    if (!storyRoot) return IS_INSTAGRAM ? 'instagram' : 'facebook';
    const link = storyRoot.querySelector('a[role="link"] span, a[href^="/"] span, h2, h3, strong');
    const txt = (link?.textContent || '').trim();
    return txt && txt.length < 40 ? txt : (IS_INSTAGRAM ? 'instagram' : 'facebook');
  }

  const igMediaWaiters = new Map(); // reqId -> resolve(result)
  function resolveIgMediaViaMain({ pk = '', shortcode = '', imgSrc = '', isVideoHint = false } = {}) {
    if (!IS_INSTAGRAM) return Promise.resolve(null);
    const reqId = `ig_${++reqSeq}`;
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        igMediaWaiters.delete(reqId);
        resolve(null);
      }, 3000);
      igMediaWaiters.set(reqId, (result) => {
        clearTimeout(timer);
        resolve(result);
      });
      window.postMessage({ source: MSG_SRC_ISO, type: 'RESOLVE_IG_MEDIA', reqId, pk, shortcode, imgSrc, isVideoHint }, '*');
    });
  }

  function extractIgShortcodeFromScope(scope) {
    const pathMatch = /^\/(?:p|reel|reels)\/([^/?#]+)/.exec(location.pathname);
    if (pathMatch) return pathMatch[1];
    if (!scope) return '';
    const link = scope.querySelector('a[href*="/p/"], a[href*="/reel/"]');
    const href = link?.getAttribute('href') || '';
    const m = /\/(?:p|reel)\/([^/?#]+)/.exec(href);
    return m ? m[1] : '';
  }

  function extractIgStoryInfoFromUrl() {
    // /stories/<username>/<pk>/
    const m = /^\/stories\/([^/?#]+)(?:\/(\d+))?/.exec(location.pathname);
    return {
      author: m?.[1] && m[1] !== 'highlights' ? m[1] : '',
      pk: m?.[2] || '',
    };
  }

  async function findActiveStoryMedia(storyRoot) {
    const scope = storyRoot || document.body;

    // 0. Instagram Relay Store resolution (gets true HD progressive .mp4 even when <video src="blob:..."> is MSE!)
    if (IS_INSTAGRAM) {
      const { pk } = extractIgStoryInfoFromUrl();
      const visibleImg = Array.from(scope.querySelectorAll('img[src*="cdninstagram"], img[src*="fbcdn.net"]'))
        .filter((img) => {
          const r = img.getBoundingClientRect();
          return r.width >= 180 && r.height >= 220 && r.left >= -50 && r.right <= window.innerWidth + 50;
        })
        .sort((a, b) => {
          const cx = window.innerWidth / 2;
          return Math.abs(a.getBoundingClientRect().left + a.getBoundingClientRect().width / 2 - cx) -
            Math.abs(b.getBoundingClientRect().left + b.getBoundingClientRect().width / 2 - cx);
        })[0];
      const hasVisibleVideo = Array.from(scope.querySelectorAll('video')).some((v) => {
        const r = v.getBoundingClientRect();
        return r.width >= 150 && r.height >= 200;
      });
      const resolved = await resolveIgMediaViaMain({
        pk,
        imgSrc: visibleImg ? (visibleImg.currentSrc || visibleImg.src) : '',
        isVideoHint: hasVisibleVideo,
      });
      if (resolved?.url) return resolved;
    }

    // 1. Video Story (Facebook CoreVideoPlayer HD MP4!)
    const videos = Array.from(scope.querySelectorAll('[data-fbus-vid-url]')).filter((el) => {
      const r = el.getBoundingClientRect();
      return r.width >= 150 && r.height >= 200 && r.left >= -50 && r.right <= window.innerWidth + 50;
    });
    if (videos.length) {
      videos.sort((a, b) => {
        const cx = window.innerWidth / 2;
        return Math.abs(a.getBoundingClientRect().left + a.getBoundingClientRect().width / 2 - cx) -
          Math.abs(b.getBoundingClientRect().left + b.getBoundingClientRect().width / 2 - cx);
      });
      const v = videos[0];
      return {
        kind: 'video',
        url: v.getAttribute('data-fbus-vid-url'),
        id: v.getAttribute('data-fbus-vid-id') || String(Date.now()),
      };
    }

    // 1b. Direct <video src="https://..."> fallback
    const directVids = Array.from(scope.querySelectorAll('video')).filter((v) => {
      const src = v.currentSrc || v.src || '';
      if (!/^https?:\/\//i.test(src)) return false;
      const r = v.getBoundingClientRect();
      return r.width >= 150 && r.height >= 200 && r.left >= -50 && r.right <= window.innerWidth + 50;
    });
    if (directVids.length) {
      return {
        kind: 'video',
        url: directVids[0].currentSrc || directVids[0].src,
        id: String(Date.now()),
      };
    }

    // 2. Photo Story (largest centered CDN image inside Story card)
    const imgs = Array.from(scope.querySelectorAll('img[src*="scontent"], img[src*="cdninstagram"], img[src*="fbcdn.net"]')).filter((img) => {
      const r = img.getBoundingClientRect();
      return r.width >= 180 && r.height >= 220 && r.left >= -50 && r.right <= window.innerWidth + 50;
    });
    if (imgs.length) {
      imgs.sort((a, b) => {
        const cx = window.innerWidth / 2;
        return Math.abs(a.getBoundingClientRect().left + a.getBoundingClientRect().width / 2 - cx) -
          Math.abs(b.getBoundingClientRect().left + b.getBoundingClientRect().width / 2 - cx);
      });
      return {
        kind: 'image',
        url: imgs[0].currentSrc || imgs[0].src,
        id: String(Date.now()),
      };
    }
    return null;
  }

  function attachStoryDownloadButton() {
    if (!location.pathname.startsWith('/stories')) return;
    ensureDownloadStyles();

    // Find FB/IG Story header control bar (supports Vietnamese & English labels on both button & inner <svg>/<title>)
    const controlBtn = Array.from(document.querySelectorAll('[role="button"], button')).find((b) => {
      const svg = b.querySelector('svg');
      const lbl = [
        b.getAttribute('aria-label') || '',
        svg?.getAttribute('aria-label') || '',
        svg?.querySelector('title')?.textContent || '',
      ].join(' ');
      if (!/Tạm dừng|Phát|Tắt tiếng|Bật tiếng|Đã tắt âm thanh|Đã bật âm thanh|Âm thanh|Pause|Play|Mute|Unmute|Audio|Toggle audio/i.test(lbl)) {
        return false;
      }
      const r = b.getBoundingClientRect();
      return r.width >= 18 && r.width <= 54 && r.top >= 0 && r.top <= 180;
    });
    if (!controlBtn) return;

    let bar = controlBtn.parentElement;
    for (let i = 0; i < 4 && bar; i++, bar = bar.parentElement) {
      const cs = getComputedStyle(bar);
      if (cs.display.includes('flex') && cs.flexDirection === 'row' && bar.querySelectorAll('[role="button"], button').length >= 2) {
        break;
      }
    }
    if (!bar || bar.querySelector('.fbus-story-dl-btn')) return;

    const storyRoot = bar.closest('[role="main"], [role="dialog"], section') || document.body;
    const dlBtn = document.createElement('button');
    dlBtn.type = 'button';
    dlBtn.className = 'fbus-story-dl-btn';
    if (IS_INSTAGRAM) {
      dlBtn.style.width = '32px';
      dlBtn.style.height = '32px';
      dlBtn.style.marginRight = '2px';
    }
    dlBtn.setAttribute('data-tip', 'Tải Story xuống');
    dlBtn.setAttribute('aria-label', 'Tải Story xuống');
    dlBtn.appendChild(makeSvg(IS_INSTAGRAM ? 'downloadIg' : 'download', IS_INSTAGRAM ? 19 : 21));
    dlBtn.addEventListener('pointerdown', (e) => e.stopPropagation(), true);
    dlBtn.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      flashDownloadButton(dlBtn, async () => {
        const media = await findActiveStoryMedia(storyRoot);
        if (!media || !media.url) return false;
        const igInfo = IS_INSTAGRAM ? extractIgStoryInfoFromUrl() : null;
        const author = igInfo?.author || getActiveStoryAuthor(bar.parentElement?.parentElement || storyRoot);
        const prefix = IS_INSTAGRAM ? 'ig_story' : 'fb_story';
        const baseName = buildReadableBaseName(prefix, author);
        const ext = media.kind === 'video' ? 'mp4' : 'jpg';
        return downloadRemoteMedia(media.url, baseName, ext, media.kind === 'video' ? 'video/mp4' : '');
      });
    });

    bar.insertBefore(dlBtn, bar.firstChild);
  }

  // --- Instagram Post/Carousel Active Media Finder (used by unified corner download button) ---
  function findActiveInstagramPostMedia(postScope) {
    if (!postScope) return { imgSrc: '', hasVideo: false, shortcode: '' };
    const shortcode = extractIgShortcodeFromScope(postScope);
    const scopeRect = postScope.getBoundingClientRect();
    const cx = scopeRect.left + scopeRect.width / 2;
    const cy = scopeRect.top + scopeRect.height / 2;

    const videos = Array.from(postScope.querySelectorAll('video')).filter((v) => {
      const r = v.getBoundingClientRect();
      return r.width >= 150 && r.height >= 150 && r.right > scopeRect.left && r.left < scopeRect.right;
    });

    const imgs = Array.from(postScope.querySelectorAll('img[src*="cdninstagram"], img[src*="fbcdn.net"]')).filter((img) => {
      const r = img.getBoundingClientRect();
      return r.width >= 160 && r.height >= 140 && !isCircularAvatar(img) &&
        r.right > scopeRect.left + 20 && r.left < scopeRect.right - 20;
    });
    imgs.sort((a, b) => {
      const ra = a.getBoundingClientRect();
      const rb = b.getBoundingClientRect();
      const da = Math.hypot(ra.left + ra.width / 2 - cx, ra.top + ra.height / 2 - cy);
      const db = Math.hypot(rb.left + rb.width / 2 - cx, rb.top + rb.height / 2 - cy);
      return da - db;
    });

    return {
      imgSrc: imgs[0] ? (imgs[0].currentSrc || imgs[0].src) : '',
      hasVideo: videos.length > 0,
      shortcode,
    };
  }

  // --- Native Facebook Photo Viewer Toolbar Button (next to 🔍+ 🔍- 🏷️ ⤢) ---
  function findPhotoViewerMainImage() {
    const imgs = Array.from(document.querySelectorAll('img[src*="scontent"]')).filter((img) => {
      const r = img.getBoundingClientRect();
      return r.width >= 240 && r.height >= 200 && r.left < window.innerWidth * 0.78 && r.top >= 0 && r.bottom <= window.innerHeight + 60;
    });
    if (!imgs.length) return null;
    imgs.sort((a, b) => {
      const ra = a.getBoundingClientRect();
      const rb = b.getBoundingClientRect();
      return rb.width * rb.height - ra.width * ra.height;
    });
    return imgs[0];
  }

  function attachPhotoViewerDownloadButton() {
    if (IS_INSTAGRAM) return;
    ensureDownloadStyles();

    const zoomBtn = Array.from(document.querySelectorAll('[role="button"], button')).find((b) => {
      const lbl = b.getAttribute('aria-label') || '';
      if (!/Phóng to|Thu nhỏ|Zoom in|Zoom out|Gắn thẻ ảnh|Tag photo|Vào chế độ toàn màn hình|Enter full screen/i.test(lbl)) return false;
      const r = b.getBoundingClientRect();
      return r.width >= 28 && r.width <= 54 && r.top >= 0 && r.top <= 90;
    });
    if (!zoomBtn) return;

    let bar = zoomBtn.parentElement;
    for (let i = 0; i < 3 && bar; i++, bar = bar.parentElement) {
      const cs = getComputedStyle(bar);
      if (cs.display.includes('flex') && cs.flexDirection === 'row' && bar.querySelectorAll('[role="button"], button').length >= 2) {
        break;
      }
    }
    if (!bar || bar.querySelector('.fbus-pv-dl-btn')) return;

    const dlBtn = document.createElement('button');
    dlBtn.type = 'button';
    dlBtn.className = 'fbus-pv-dl-btn';
    dlBtn.setAttribute('data-tip', 'Tải ảnh gốc');
    dlBtn.setAttribute('aria-label', 'Tải ảnh gốc');
    dlBtn.appendChild(makeSvg('download', 20));
    dlBtn.addEventListener('pointerdown', (e) => e.stopPropagation(), true);
    dlBtn.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      flashDownloadButton(dlBtn, async () => {
        const img = findPhotoViewerMainImage();
        if (!img) return false;
        const url = img.currentSrc || img.src;
        if (!url) return false;
        const author = extractAuthorFromScope(document.querySelector('[role="complementary"]') || document.body);
        const name = buildReadableBaseName('fb_photo', author);
        return downloadRemoteMedia(url, name, 'jpg', '');
      });
    });

    bar.insertBefore(dlBtn, bar.firstChild);
  }

  // --- Zero-DOM-Mutation Floating Shadow DOM Download Pill for Feed, Comments, Reels & IG ---
  // Touches ZERO Facebook/Instagram feed DOM nodes -> NEVER breaks Newsfeed image layout or gets swallowed by <a> links!
  function isCircularAvatar(img) {
    const r = img.getBoundingClientRect();
    const cs = getComputedStyle(img);
    const rad = parseFloat(cs.borderTopLeftRadius) || 0;
    if (Math.abs(r.width - r.height) < 6 && rad >= r.width * 0.42) return true;
    const parentCs = img.parentElement ? getComputedStyle(img.parentElement) : null;
    if (parentCs) {
      const pRad = parseFloat(parentCs.borderTopLeftRadius) || 0;
      if (Math.abs(r.width - r.height) < 6 && pRad >= r.width * 0.42) return true;
    }
    return false;
  }

  const PRIVACY_BLUR_STYLE_ID = 'metakit-privacy-blur-style';
  function ensurePrivacyBlurStyles() {
    if (document.getElementById(PRIVACY_BLUR_STYLE_ID) || !document.head) return;
    const st = document.createElement('style');
    st.id = PRIVACY_BLUR_STYLE_ID;
    st.textContent = `
      /* Privacy Blur Mode (Alt+B): blurs Messenger & IG Direct thread lists + message bubbles; hover any item to peek! */
      html.metakit-privacy-blur [role="grid"][aria-label*="Đoạn chat"] [role="row"],
      html.metakit-privacy-blur [role="grid"][aria-label*="Chats"] [role="row"],
      html.metakit-privacy-blur [role="navigation"]:not([aria-label="Facebook"]) [role="gridcell"],
      html.metakit-privacy-blur [role="navigation"]:not([aria-label="Facebook"]) a[href*="/messages/t/"],
      html.metakit-privacy-blur [role="navigation"]:not([aria-label="Facebook"]) a[href*="/messages/e2ee/"],
      html.metakit-privacy-blur [role="log"] [role="article"],
      html.metakit-privacy-blur [role="log"] [role="row"],
      html.metakit-privacy-blur[data-metakit-ig-direct="1"] [role="navigation"] div[role="button"]:has(img),
      html.metakit-privacy-blur[data-metakit-ig-direct="1"] [role="main"] [role="article"],
      html.metakit-privacy-blur[data-metakit-ig-direct="1"] a[aria-label*="Open the profile page"] {
        filter: blur(8px) !important;
        transition: filter 150ms cubic-bezier(0.23, 1, 0.32, 1) !important;
      }
      html.metakit-privacy-blur [role="grid"][aria-label*="Đoạn chat"] [role="row"]:hover,
      html.metakit-privacy-blur [role="grid"][aria-label*="Chats"] [role="row"]:hover,
      html.metakit-privacy-blur [role="navigation"]:not([aria-label="Facebook"]) [role="gridcell"]:hover,
      html.metakit-privacy-blur [role="navigation"]:not([aria-label="Facebook"]) a[href*="/messages/t/"]:hover,
      html.metakit-privacy-blur [role="navigation"]:not([aria-label="Facebook"]) a[href*="/messages/e2ee/"]:hover,
      html.metakit-privacy-blur [role="log"] [role="article"]:hover,
      html.metakit-privacy-blur [role="log"] [role="row"]:hover,
      html.metakit-privacy-blur[data-metakit-ig-direct="1"] [role="navigation"] div[role="button"]:has(img):hover,
      html.metakit-privacy-blur[data-metakit-ig-direct="1"] [role="main"] [role="article"]:hover,
      html.metakit-privacy-blur[data-metakit-ig-direct="1"] a[aria-label*="Open the profile page"]:hover {
        filter: none !important;
      }
    `;
    document.head.appendChild(st);
  }

  function syncPrivacyBlurRouteAttr() {
    const isIgDirect = IS_INSTAGRAM && location.pathname.startsWith('/direct');
    if (isIgDirect) {
      document.documentElement.setAttribute('data-metakit-ig-direct', '1');
    } else {
      document.documentElement.removeAttribute('data-metakit-ig-direct');
    }
  }

  function applyPrivacyBlurState(enabled) {
    const on = Boolean(enabled);
    syncPrivacyBlurRouteAttr();
    if (on) ensurePrivacyBlurStyles();
    document.documentElement.classList.toggle('metakit-privacy-blur', on);
  }

  // Global Alt+B hotkey to toggle Privacy Blur instantaneously across all FB/IG/Vault tabs
  document.addEventListener('keydown', (ev) => {
    if (ev.altKey && !ev.ctrlKey && !ev.metaKey && !ev.shiftKey && ev.code === 'KeyB') {
      const tag = (ev.target?.tagName || '').toLowerCase();
      if (tag === 'input' || tag === 'textarea' || ev.target?.isContentEditable) return;
      ev.preventDefault();
      const next = !cachedSettings.privacyBlur;
      cachedSettings = { ...cachedSettings, privacyBlur: next };
      applyPrivacyBlurState(next);
      sendBg({ type: 'SAVE_SETTINGS', settings: { privacyBlur: next } });
    }
  });

  const videoTagWaiters = new Map(); // reqId -> resolve()
  const albumWaiters = new Map(); // reqId -> resolve(items)
  const avatarWaiters = new Map(); // reqId -> resolve(result)
  let lastTagVideoPing = 0;

  function requestTagVideosNow() {
    const reqId = `tv_${++reqSeq}`;
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        videoTagWaiters.delete(reqId);
        resolve();
      }, 600);
      videoTagWaiters.set(reqId, () => {
        clearTimeout(timer);
        resolve();
      });
      window.postMessage({ source: MSG_SRC_ISO, type: 'TAG_VIDEOS_NOW', reqId }, '*');
    });
  }

  function resolveAlbumViaMain({ shortcode = '', imgSrc = '' } = {}) {
    const reqId = `alb_${++reqSeq}`;
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        albumWaiters.delete(reqId);
        resolve([]);
      }, 3000);
      albumWaiters.set(reqId, (items) => {
        clearTimeout(timer);
        resolve(Array.isArray(items) ? items : []);
      });
      window.postMessage({ source: MSG_SRC_ISO, type: 'RESOLVE_ALBUM_MEDIA', reqId, shortcode, imgSrc }, '*');
    });
  }

  function resolveProfileAvatarViaMain({ username = '', fallbackUrl = '', isCover = false } = {}) {
    const reqId = `av_${++reqSeq}`;
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        avatarWaiters.delete(reqId);
        resolve(fallbackUrl ? { url: fallbackUrl, author: username } : null);
      }, 6500);
      avatarWaiters.set(reqId, (res) => {
        clearTimeout(timer);
        resolve(res);
      });
      window.postMessage({ source: MSG_SRC_ISO, type: 'RESOLVE_PROFILE_AVATAR', reqId, username, fallbackUrl, isCover }, '*');
    });
  }

  function requestAlbumZipFromBg(items, filename) {
    const port = ensureMediaPort();
    if (!port || !items?.length) return Promise.resolve(null);
    const reqId = `zip_${++reqSeq}`;
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        readWaiters.delete(reqId);
        resolve(null);
      }, 45_000);
      readWaiters.set(reqId, {
        meta: null,
        chunks: null,
        resolve: (val) => {
          clearTimeout(timer);
          resolve(val);
        },
      });
      try {
        port.postMessage({ type: 'BUILD_ALBUM_ZIP', reqId, items, filename });
      } catch {
        clearTimeout(timer);
        readWaiters.delete(reqId);
        resolve(null);
      }
    });
  }

  // Sleek in-page Shadow DOM HD Lightbox for Profile Avatar / Cover HD viewing & downloading
  function openHdMediaLightbox(url, baseName) {
    if (!url) return;
    const prevLb = document.getElementById('metakit-hd-lightbox');
    if (prevLb) {
      if (typeof prevLb.__mkClose === 'function') prevLb.__mkClose();
      else prevLb.remove();
    }
    const host = document.createElement('div');
    host.id = 'metakit-hd-lightbox';
    host.style.cssText = 'position:fixed;inset:0;z-index:2147483645;';
    const shadow = host.attachShadow({ mode: 'open' });
    const style = document.createElement('style');
    style.textContent = `
      .bg {
        position: fixed; inset: 0; background: rgba(0, 0, 0, 0.88);
        backdrop-filter: blur(18px); -webkit-backdrop-filter: blur(18px);
        display: flex; flex-direction: column; align-items: center; justify-content: center;
        padding: 64px 28px 28px; box-sizing: border-box;
        font-family: "Segoe UI", system-ui, -apple-system, sans-serif;
        animation: fadeIn 160ms cubic-bezier(0.23, 1, 0.32, 1);
      }
      @keyframes fadeIn { from { opacity: 0; } to { opacity: 1; } }
      .bar {
        position: fixed; top: 0; left: 0; right: 0; height: 60px; padding: 0 20px;
        display: flex; align-items: center; justify-content: space-between;
      }
      .btn {
        height: 40px; padding: 0 14px; border-radius: 999px; border: 0;
        background: rgba(58, 59, 60, 0.78); color: #F0F2F5; cursor: pointer;
        display: inline-flex; align-items: center; gap: 7px; font-size: 13.5px; font-weight: 600;
        transition: background-color 130ms ease, transform 110ms ease;
      }
      .btn.icon { width: 40px; padding: 0; justify-content: center; }
      .btn:hover { background: rgba(78, 79, 80, 0.96); }
      .btn:active { transform: scale(0.95); }
      .btn.done { background: rgba(34, 139, 64, 0.9); }
      .photo {
        max-width: min(92vw, 1080px); max-height: 82vh; width: auto; height: auto;
        border-radius: 10px; object-fit: contain;
        box-shadow: 0 16px 48px rgba(0, 0, 0, 0.55); user-select: none;
      }
    `;
    shadow.appendChild(style);

    const bg = document.createElement('div');
    bg.className = 'bg';
    const close = () => {
      document.removeEventListener('keydown', onKey);
      host.remove();
    };
    host.__mkClose = close;
    const onKey = (ev) => {
      if (ev.key === 'Escape') close();
    };
    document.addEventListener('keydown', onKey);
    bg.addEventListener('click', (ev) => {
      if (ev.target === bg) close();
    });

    const bar = document.createElement('div');
    bar.className = 'bar';
    const closeBtn = document.createElement('button');
    closeBtn.className = 'btn icon';
    closeBtn.title = 'Đóng (Esc)';
    closeBtn.appendChild(makeSvg('close', 20));
    closeBtn.addEventListener('click', close);

    const dlBtn = document.createElement('button');
    dlBtn.className = 'btn';
    dlBtn.appendChild(makeSvg('download', 17));
    let defaultLabel = 'Tải ảnh HD';
    const dlTxt = document.createElement('span');
    dlTxt.textContent = defaultLabel;
    dlBtn.appendChild(dlTxt);
    dlBtn.addEventListener('click', async (ev) => {
      ev.stopPropagation();
      dlTxt.textContent = 'Đang tải...';
      const ok = await downloadRemoteMedia(url, baseName || buildReadableBaseName(IS_INSTAGRAM ? 'ig_avatar' : 'fb_avatar', ''), 'jpg', '');
      if (ok) {
        dlBtn.classList.add('done');
        dlTxt.textContent = 'Đã tải xuống';
        setTimeout(() => {
          dlBtn.classList.remove('done');
          dlTxt.textContent = defaultLabel;
        }, 1600);
      } else {
        dlTxt.textContent = defaultLabel;
      }
    });

    bar.appendChild(closeBtn);
    bar.appendChild(dlBtn);
    bg.appendChild(bar);

    const img = document.createElement('img');
    img.className = 'photo';
    img.alt = baseName || 'Avatar HD';
    const updateDims = () => {
      if (img.naturalWidth && img.naturalHeight) {
        defaultLabel = `Tải ảnh HD · ${img.naturalWidth}×${img.naturalHeight}`;
        if (dlTxt.textContent.startsWith('Tải ảnh HD')) {
          dlTxt.textContent = defaultLabel;
        }
      }
    };
    img.addEventListener('load', updateDims);
    img.src = url;
    if (img.complete && img.naturalWidth) updateDims();
    bg.appendChild(img);

    shadow.appendChild(bg);
    (document.documentElement || document.body).appendChild(host);
  }

  let floatHost = null;
  let floatBar = null;
  let floatPill = null;
  let floatIconSlot = null;
  let floatAlbumBtn = null;
  let floatAlbumIconSlot = null;
  let floatTarget = null; // { kind: 'image'|'video'|'voice'|'avatar'|'cover', el, url, id, hasAlbum, authorHint }
  let floatHideTimer = null;
  let floatPointerOverPill = false;

  function ensureFloatingDownloadPortal() {
    if (floatHost && floatHost.isConnected) return;
    floatHost = document.createElement('div');
    floatHost.id = 'metakit-dl-portal';
    floatHost.style.cssText = 'position:fixed;inset:0;pointer-events:none;z-index:2147483640;';
    const shadow = floatHost.attachShadow({ mode: 'open' });

    const style = document.createElement('style');
    style.textContent = `
      .mk-bar {
        position: fixed;
        top: 0;
        left: 0;
        display: inline-flex;
        align-items: center;
        gap: 6px;
        pointer-events: none;
        opacity: 0;
        transform: translate3d(-9999px, -9999px, 0) scale(0.94);
        transition: opacity 140ms cubic-bezier(0.23, 1, 0.32, 1);
      }
      .mk-bar.visible {
        opacity: 1;
        pointer-events: auto;
      }
      .mk-pill {
        position: relative;
        width: var(--mk-size, 32px);
        height: var(--mk-size, 32px);
        padding: 0;
        border-radius: 50%;
        border: 0;
        background: rgba(24, 25, 26, 0.56);
        backdrop-filter: blur(8px);
        -webkit-backdrop-filter: blur(8px);
        color: rgba(255, 255, 255, 0.94);
        font-family: "Segoe UI Historic", "Segoe UI", system-ui, -apple-system, Helvetica, Arial, sans-serif;
        display: inline-flex;
        align-items: center;
        justify-content: center;
        cursor: pointer;
        box-shadow: 0 1px 4px rgba(0, 0, 0, 0.28);
        user-select: none;
        transition: background-color 130ms ease, transform 110ms cubic-bezier(0.23, 1, 0.32, 1);
      }
      .mk-pill.hidden {
        display: none;
      }
      .mk-pill:hover {
        background: rgba(24, 25, 26, 0.82);
        color: #FFFFFF;
      }
      .mk-pill:active {
        transform: scale(0.93);
      }
      .mk-pill.done {
        background: rgba(34, 139, 64, 0.88);
      }
      .mk-pill[data-tip]::after {
        content: attr(data-tip);
        position: absolute;
        bottom: calc(100% + 8px);
        right: 0;
        background: rgba(24, 25, 26, 0.90);
        color: #F0F2F5;
        font-size: 12px;
        font-weight: 500;
        line-height: 16px;
        padding: 5px 9px;
        border-radius: 6px;
        white-space: nowrap;
        pointer-events: none;
        opacity: 0;
        transform: translateY(3px) scale(0.96);
        box-shadow: 0 4px 12px rgba(0, 0, 0, 0.34);
        transition: opacity 120ms cubic-bezier(0.23, 1, 0.32, 1) 140ms, transform 120ms cubic-bezier(0.23, 1, 0.32, 1) 140ms;
      }
      .mk-bar.tip-left .mk-pill[data-tip]::after {
        right: auto;
        left: 0;
      }
      .mk-bar.tip-bottom .mk-pill[data-tip]::after {
        bottom: auto;
        top: calc(100% + 8px);
        transform: translateY(-3px) scale(0.96);
      }
      .mk-pill[data-tip]:hover::after {
        opacity: 1;
        transform: translateY(0) scale(1);
      }
      .mk-ic {
        display: inline-flex;
        align-items: center;
        justify-content: center;
      }
    `;
    shadow.appendChild(style);

    floatBar = document.createElement('div');
    floatBar.className = 'mk-bar';
    floatBar.addEventListener('pointerenter', () => {
      floatPointerOverPill = true;
      clearTimeout(floatHideTimer);
    });
    floatBar.addEventListener('pointerleave', () => {
      floatPointerOverPill = false;
      scheduleHideFloatPill();
    });
    floatBar.addEventListener('pointerdown', (e) => {
      e.stopPropagation();
    }, true);

    floatPill = document.createElement('button');
    floatPill.type = 'button';
    floatPill.className = 'mk-pill';
    floatPill.setAttribute('data-tip', 'Tải xuống');
    floatPill.setAttribute('aria-label', 'Tải xuống');
    floatIconSlot = document.createElement('span');
    floatIconSlot.className = 'mk-ic';
    floatIconSlot.appendChild(makeSvg(IS_INSTAGRAM ? 'downloadIg' : 'download', 16));
    floatPill.appendChild(floatIconSlot);

    floatPill.addEventListener('click', async (e) => {
      e.preventDefault();
      e.stopPropagation();
      const t = floatTarget;
      if (!t || floatPill.dataset.busy === '1') return;

      // Profile Avatar / Cover HD -> resolve highest-res & open fullscreen HD Lightbox!
      if (t.kind === 'avatar' || t.kind === 'cover') {
        floatPill.dataset.busy = '1';
        const origTip = floatPill.getAttribute('data-tip') || 'Xem ảnh HD';
        floatPill.setAttribute('data-tip', 'Đang lấy ảnh HD...');
        try {
          const resolved = await resolveProfileAvatarViaMain({
            username: t.authorHint || '',
            fallbackUrl: t.url,
            isCover: t.kind === 'cover',
          });
          const hdUrl = resolved?.url || t.url;
          const prefix = IS_INSTAGRAM ? 'ig' : 'fb';
          const kindSlug = t.kind === 'cover' ? 'cover' : 'avatar';
          const name = buildReadableBaseName(`${prefix}_${kindSlug}`, resolved?.author || t.authorHint || extractAuthorFromScope(t.el));
          openHdMediaLightbox(hdUrl, name);
        } catch {}
        floatPill.setAttribute('data-tip', origTip);
        floatPill.dataset.busy = '0';
        return;
      }

      floatPill.dataset.busy = '1';
      const origTip = floatPill.getAttribute('data-tip') || 'Tải xuống';
      floatPill.setAttribute('data-tip', 'Đang tải...');

      let ok = false;
      try {
        const prefix = IS_INSTAGRAM ? 'ig' : 'fb';
        const author = extractAuthorFromScope(t.el);
        if (t.kind === 'voice') {
          ok = await downloadVoiceFromElement(t.el);
        } else if (t.kind === 'video') {
          let vidUrl = t.url || t.el?.getAttribute?.('data-fbus-vid-url') || '';
          if (IS_INSTAGRAM && (!vidUrl || !/^https?:\/\//i.test(vidUrl))) {
            const scope = t.el.closest?.('article, [role="dialog"], section') || document.body;
            const info = findActiveInstagramPostMedia(scope);
            const resolved = await resolveIgMediaViaMain({
              shortcode: info.shortcode,
              imgSrc: info.imgSrc,
              isVideoHint: true,
            });
            if (resolved?.url) vidUrl = resolved.url;
          } else if (!IS_INSTAGRAM && (!vidUrl || !/^https?:\/\//i.test(vidUrl))) {
            await requestTagVideosNow();
            vidUrl =
              t.el?.getAttribute?.('data-fbus-vid-url') ||
              t.el?.closest?.('[data-fbus-vid-url]')?.getAttribute?.('data-fbus-vid-url') ||
              t.el?.querySelector?.('[data-fbus-vid-url]')?.getAttribute?.('data-fbus-vid-url') ||
              '';
          }
          if (vidUrl) {
            ok = await downloadRemoteMedia(vidUrl, buildReadableBaseName(`${prefix}_video`, author), 'mp4', 'video/mp4');
          }
        } else if (t.kind === 'image') {
          let imgUrl = t.url;
          if (IS_INSTAGRAM) {
            const scope = t.el.closest?.('article, [role="dialog"], section');
            const shortcode = extractIgShortcodeFromScope(scope);
            const resolved = await resolveIgMediaViaMain({ shortcode, imgSrc: t.url, isVideoHint: false });
            if (resolved?.url && resolved.kind === 'image') imgUrl = resolved.url;
          }
          ok = await downloadRemoteMedia(imgUrl, buildReadableBaseName(`${prefix}_photo`, author), 'jpg', '');
        }
      } catch {}

      if (ok) {
        const curSz = Number(floatPill.dataset.iconSize) || 16;
        floatPill.classList.add('done');
        floatIconSlot.replaceChildren(makeSvg('check', curSz));
        floatPill.setAttribute('data-tip', 'Đã tải xuống');
        setTimeout(() => {
          floatPill.classList.remove('done');
          floatIconSlot.replaceChildren(makeSvg(IS_INSTAGRAM ? 'downloadIg' : 'download', curSz));
          floatPill.setAttribute('data-tip', origTip);
          floatPill.dataset.busy = '0';
        }, 1600);
      } else {
        floatPill.setAttribute('data-tip', origTip);
        floatPill.dataset.busy = '0';
      }
    });

    // Secondary Carousel / Album bulk-download (.zip) button (only visible on multi-slide posts!)
    floatAlbumBtn = document.createElement('button');
    floatAlbumBtn.type = 'button';
    floatAlbumBtn.className = 'mk-pill hidden';
    floatAlbumBtn.setAttribute('data-tip', 'Tải tất cả (.zip)');
    floatAlbumBtn.setAttribute('aria-label', 'Tải tất cả album dạng ZIP');
    floatAlbumIconSlot = document.createElement('span');
    floatAlbumIconSlot.className = 'mk-ic';
    floatAlbumIconSlot.appendChild(makeSvg('album', 15));
    floatAlbumBtn.appendChild(floatAlbumIconSlot);

    floatAlbumBtn.addEventListener('click', async (e) => {
      e.preventDefault();
      e.stopPropagation();
      const t = floatTarget;
      if (!t || floatAlbumBtn.dataset.busy === '1') return;
      floatAlbumBtn.dataset.busy = '1';
      floatAlbumBtn.setAttribute('data-tip', 'Đang đóng gói .zip...');
      let ok = false;
      try {
        const scope = t.el.closest?.('article, [role="article"], [role="dialog"], section');
        const shortcode = IS_INSTAGRAM ? extractIgShortcodeFromScope(scope) : '';
        const imgSrc = t.kind === 'image' ? t.url : (IS_INSTAGRAM ? findActiveInstagramPostMedia(scope).imgSrc : '');
        const items = await resolveAlbumViaMain({ shortcode, imgSrc });
        if (items.length >= 2) {
          const prefix = IS_INSTAGRAM ? 'ig_album' : 'fb_album';
          const author = extractAuthorFromScope(t.el);
          const zipName = `${buildReadableBaseName(prefix, author)}.zip`;
          const res = await requestAlbumZipFromBg(items, zipName);
          if (res?.blob && res.blob.size > 0) {
            triggerDownload(res.blob, zipName, 'application/zip');
            ok = true;
          }
        }
      } catch {}
      if (ok) {
        floatAlbumBtn.classList.add('done');
        floatAlbumIconSlot.replaceChildren(makeSvg('check', 15));
        floatAlbumBtn.setAttribute('data-tip', 'Đã tải album .zip');
        setTimeout(() => {
          floatAlbumBtn.classList.remove('done');
          floatAlbumIconSlot.replaceChildren(makeSvg('album', 15));
          floatAlbumBtn.setAttribute('data-tip', 'Tải tất cả (.zip)');
          floatAlbumBtn.dataset.busy = '0';
        }, 1600);
      } else {
        floatAlbumBtn.setAttribute('data-tip', 'Không tìm thấy nhiều ảnh');
        setTimeout(() => {
          floatAlbumBtn.setAttribute('data-tip', 'Tải tất cả (.zip)');
          floatAlbumBtn.dataset.busy = '0';
        }, 1400);
      }
    });

    floatBar.appendChild(floatPill);
    floatBar.appendChild(floatAlbumBtn);
    shadow.appendChild(floatBar);
    (document.documentElement || document.body).appendChild(floatHost);
  }

  function getVisibleMediaRect(el) {
    if (!el || !el.isConnected) return null;
    const raw = el.getBoundingClientRect();
    let left = Math.max(0, raw.left);
    let top = Math.max(0, raw.top);
    let right = Math.min(window.innerWidth, raw.right);
    let bottom = Math.min(window.innerHeight, raw.bottom);

    // Intersect with wrapping <a href> collage tile & any clipping/scrollable ancestors (e.g. post modal dialog, comment box)
    const linkTile = el.closest?.('a[href]');
    if (linkTile) {
      const lr = linkTile.getBoundingClientRect();
      if (lr.width > 40 && lr.height > 40) {
        left = Math.max(left, lr.left);
        top = Math.max(top, lr.top);
        right = Math.min(right, lr.right);
        bottom = Math.min(bottom, lr.bottom);
      }
    }
    let cur = el.parentElement;
    while (cur && cur !== document.documentElement) {
      const cs = getComputedStyle(cur);
      const ovX = cs.overflowX;
      const ovY = cs.overflowY;
      if (ovX === 'hidden' || ovX === 'auto' || ovX === 'scroll' || ovX === 'clip' ||
          ovY === 'hidden' || ovY === 'auto' || ovY === 'scroll' || ovY === 'clip' ||
          cur.getAttribute('role') === 'dialog') {
        const cr = cur.getBoundingClientRect();
        left = Math.max(left, cr.left);
        top = Math.max(top, cr.top);
        right = Math.min(right, cr.right);
        bottom = Math.min(bottom, cr.bottom);
      }
      cur = cur.parentElement;
    }
    const width = right - left;
    const height = bottom - top;
    if (width < 60 || height < 40) return null;
    return { left, top, right, bottom, width, height };
  }

  function getTrueMediaBox(el) {
    if (!el || !el.isConnected) return null;
    const raw = el.getBoundingClientRect();
    let left = raw.left;
    let top = raw.top;
    let right = raw.right;
    let bottom = raw.bottom;
    const linkTile = el.closest?.('a[href]');
    if (linkTile) {
      const lr = linkTile.getBoundingClientRect();
      if (lr.width > 40 && lr.height > 40) {
        left = Math.max(left, lr.left);
        top = Math.max(top, lr.top);
        right = Math.min(right, lr.right);
        bottom = Math.min(bottom, lr.bottom);
      }
    }
    return { left, top, right, bottom };
  }

  // Multi-pass collision avoidance: slides cleanly past up to 3 adjacent native corner buttons (e.g. Reels 🔇 + ▶)
  // AND matches the native button's exact diameter (40x40 on FB Reels) & vertical alignment!
  function avoidNativeButtonCollision(x, y, pillSize, barWidth, box, alignLeft) {
    let curX = x;
    let curY = y;
    let curSize = pillSize;
    let curBarW = barWidth;

    for (let step = 0; step < 3; step++) {
      const cx = curX + curSize / 2;
      const cy = curY + curSize / 2;
      const els = document.elementsFromPoint(cx, cy);
      let collided = false;
      for (const el of els) {
        if (el.id === 'metakit-dl-portal') continue;
        const nativeBtn = el.closest?.('[role="button"], button');
        if (!nativeBtn) continue;
        const br = nativeBtn.getBoundingClientRect();
        if (br.width < 18 || br.width > 56 || br.height < 18 || br.height > 56) continue;
        const matchedSize = Math.max(32, Math.min(40, Math.round(Math.min(br.width, br.height))));
        const delta = matchedSize - curSize;
        const nextBarW = curBarW + (barWidth > pillSize ? delta * 2 : delta);
        const nextX = alignLeft ? br.right + 8 : br.left - nextBarW - 8;
        const nextY = br.top + (br.height - matchedSize) / 2;
        if (nextX >= box.left + 4 && nextX + nextBarW <= box.right - 4) {
          curX = nextX;
          curY = nextY;
          curSize = matchedSize;
          curBarW = nextBarW;
          collided = true;
          break;
        }
      }
      if (!collided) break;
    }
    return { x: curX, y: curY, size: curSize, barWidth: curBarW };
  }

  function positionFloatPill(target) {
    if (!floatBar || !floatPill || !target?.el?.isConnected) return;
    const vis = getVisibleMediaRect(target.el);
    const box = getTrueMediaBox(target.el);
    if (!vis || !box) {
      hideFloatPillNow();
      return;
    }
    const showAlbum = Boolean(target.hasAlbum) && floatAlbumBtn;
    if (floatAlbumBtn) {
      floatAlbumBtn.classList.toggle('hidden', !showAlbum);
    }

    let pillSize = 32;
    let barWidth = showAlbum ? pillSize * 2 + 6 : pillSize;
    const pad = 12;
    let x;
    let y;
    let alignLeft = false;

    const isTheaterOrModal = Boolean(
      /^\/(reel|reels|watch)\b/i.test(location.pathname) ||
      target.el.closest?.('[role="dialog"]')
    );

    // Anchor strictly to the media's TRUE corner (NEVER clamp an off-screen corner into the middle of the media!)
    if (target.kind === 'avatar') {
      x = box.right - barWidth - 6;
      y = box.bottom - pillSize - 6;
      floatBar.classList.remove('tip-left', 'tip-bottom');
    } else if (IS_INSTAGRAM) {
      alignLeft = true;
      if (location.pathname.startsWith('/reels')) {
        x = box.left + pad;
        y = box.top + pad;
        floatBar.classList.add('tip-left', 'tip-bottom');
      } else {
        x = box.left + pad;
        y = box.bottom - pillSize - pad;
        floatBar.classList.add('tip-left');
        floatBar.classList.remove('tip-bottom');
      }
    } else if (target.kind === 'video') {
      alignLeft = true;
      x = box.left + pad;
      y = box.top + pad;
      floatBar.classList.add('tip-left', 'tip-bottom');
    } else {
      x = box.right - barWidth - pad;
      y = box.bottom - pillSize - pad;
      floatBar.classList.remove('tip-left', 'tip-bottom');
    }

    if (target.kind !== 'avatar') {
      const nudged = avoidNativeButtonCollision(x, y, pillSize, barWidth, box, alignLeft);
      x = nudged.x;
      y = nudged.y;
      pillSize = nudged.size;
      barWidth = nudged.barWidth;
    }

    // Theater/Reels overlays start near top=0..16px! Only enforce minTop=60 on scrolled FB Feed/Profile pages.
    const minTop = IS_INSTAGRAM || isTheaterOrModal ? 4 : 60;
    if (
      x < vis.left + 2 ||
      x + barWidth > vis.right - 2 ||
      y < Math.max(vis.top + 2, minTop) ||
      y + pillSize > vis.bottom - 2
    ) {
      hideFloatPillNow();
      return;
    }
    floatBar.style.setProperty('--mk-size', `${pillSize}px`);
    const desiredIconSize = pillSize >= 38 ? 18 : 16;
    const iconName = (target.kind === 'avatar' || target.kind === 'cover')
      ? 'expand'
      : (IS_INSTAGRAM ? 'downloadIg' : 'download');
    const iconSig = `${iconName}_${desiredIconSize}`;
    if (floatIconSlot && floatPill.dataset.busy !== '1' && floatPill.dataset.iconSig !== iconSig) {
      floatPill.dataset.iconSig = iconSig;
      floatPill.dataset.iconSize = String(desiredIconSize);
      floatIconSlot.replaceChildren(makeSvg(iconName, desiredIconSize));
    }
    floatBar.style.transform = `translate3d(${Math.round(x)}px, ${Math.round(y)}px, 0) scale(1)`;
    floatBar.classList.add('visible');
  }

  function isFacebookSuggestionCard(el) {
    // Reject "Gợi ý nhóm", "Những người bạn có thể biết", "Tham gia nhóm", "Thêm bạn bè", Stories/Reels shelves
    let cur = el.parentElement;
    for (let i = 0; i < 6 && cur && cur !== document.body; i++, cur = cur.parentElement) {
      const aria = cur.getAttribute('aria-label') || '';
      if (/Gợi ý|Suggested|Những người bạn|People you may know|Tin|Stories|Reels/i.test(aria)) return true;
      if (cur.querySelector('[aria-label*="Tham gia nhóm"], [aria-label*="Join group"], [aria-label*="Thêm bạn bè"], [aria-label*="Add friend"]')) {
        return true;
      }
    }
    const link = el.closest('a[href]');
    if (link) {
      const href = link.getAttribute('href') || '';
      const isPostPhotoLink = /\/photo|\/photos\/|fbid=|\/posts\/|\/permalink\/|comment_id=|set=pcb\.|set=gm\./i.test(href);
      const isNonMediaCard = /^\/?(groups\/[^/?#]+\/?(\?|$)|friends|events|marketplace|pages|profile\.php)/i.test(href.replace(/^https?:\/\/[^/]+/, ''));
      if (isNonMediaCard && !isPostPhotoLink) return true;
    }
    return false;
  }

  function hideFloatPillNow() {
    if (!floatBar || floatPill?.dataset.busy === '1' || floatAlbumBtn?.dataset.busy === '1') return;
    floatBar.classList.remove('visible');
    floatTarget = null;
  }

  function scheduleHideFloatPill() {
    clearTimeout(floatHideTimer);
    floatHideTimer = setTimeout(() => {
      if (!floatPointerOverPill) hideFloatPillNow();
    }, 180);
  }

  function isOpaqueOccludingLayer(el) {
    if (!el || el.tagName === 'IMG' || el.tagName === 'VIDEO' || el.tagName === 'HTML' || el.tagName === 'BODY') {
      return false;
    }
    const bg = getComputedStyle(el).backgroundColor || '';
    const m = /rgba?\(\s*\d+,\s*\d+,\s*\d+(?:,\s*([\d.]+))?\s*\)/.exec(bg);
    if (!m) return false;
    const alpha = m[1] !== undefined ? Number(m[1]) : 1;
    return alpha >= 0.85;
  }

  function postHasMultipleMedia(el) {
    const scope = el.closest?.('article, [role="article"], [role="dialog"]');
    if (!scope) return false;
    if (IS_INSTAGRAM) {
      return Boolean(
        scope.querySelector('button[aria-label="Next"], button[aria-label="Tiếp"], button[aria-label="Go back"], button[aria-label="Quay lại"]')
      );
    }
    const photoLinks = scope.querySelectorAll('a[href*="/photo"] img[src*="scontent"], a[href*="fbid="] img[src*="scontent"]');
    return photoLinks.length >= 2;
  }

  function detectProfileAvatarOrCover(stack) {
    // Detect large profile avatar (>= 96px) or Facebook cover photo (>= 480x160) on profile pages
    const path = location.pathname;
    const isIgProfile = IS_INSTAGRAM && /^\/[a-zA-Z0-9._]{2,30}\/?$/.test(path) && !/^\/(explore|reels|direct|stories|accounts)\b/i.test(path);
    const igUsername = isIgProfile ? path.replace(/^\/|\/$/g, '') : '';

    for (const el of stack) {
      if (el.closest?.('[role="banner"], [role="navigation"], [role="log"]')) continue;
      if (IS_INSTAGRAM && isIgProfile && el.tagName === 'IMG') {
        const src = el.currentSrc || el.src || '';
        const r = el.getBoundingClientRect();
        if (src && (src.includes('cdninstagram') || src.includes('fbcdn.net')) && r.width >= 96 && r.width <= 260 && Math.abs(r.width - r.height) < 12 && el.closest('header')) {
          return { kind: 'avatar', el, url: src, authorHint: igUsername, label: 'Xem & tải Avatar HD' };
        }
      }
      if (!IS_INSTAGRAM) {
        // Facebook profile avatar (either <svg><image> or circular <img> >= 110px near top of profile)
        if (el.tagName === 'image' || el.tagName === 'IMAGE' || el.tagName === 'svg' || el.tagName === 'SVG') {
          const svg = el.tagName.toLowerCase() === 'svg' ? el : el.closest('svg');
          const imgNode = svg?.querySelector('image');
          const href = imgNode ? (imgNode.getAttribute('xlink:href') || imgNode.getAttribute('href') || '') : '';
          if (svg && href && href.includes('scontent')) {
            const r = svg.getBoundingClientRect();
            if (r.width >= 110 && r.width <= 260 && Math.abs(r.width - r.height) < 16 && r.top >= 40 && r.top <= 480) {
              return { kind: 'avatar', el: svg, url: href, authorHint: svg.getAttribute('aria-label') || '', label: 'Xem & tải Avatar HD' };
            }
          }
        }
        if (el.tagName === 'IMG') {
          const src = el.currentSrc || el.src || '';
          if (!src || !src.includes('scontent')) continue;
          const r = el.getBoundingClientRect();
          if (r.width >= 110 && r.width <= 260 && Math.abs(r.width - r.height) < 16 && isCircularAvatar(el) && r.top >= 40 && r.top <= 480) {
            return { kind: 'avatar', el, url: src, authorHint: '', label: 'Xem & tải Avatar HD' };
          }
          if (el.getAttribute('data-imgperflogname') === 'profileCoverPhoto' && r.width >= 420 && r.height >= 140) {
            return { kind: 'cover', el, url: src, authorHint: '', label: 'Xem & tải Ảnh bìa HD' };
          }
        }
      }
    }
    return null;
  }

  function detectMediaUnderPointer(x, y) {
    if (!cachedSettings.showMediaDownloadButtons) return null;
    if (location.pathname.startsWith('/stories')) return null;

    const rawStack = document.elementsFromPoint(x, y);
    if (!rawStack || !rawStack.length) return null;

    const topDialog = rawStack[0]?.closest?.('[role="dialog"]') || null;

    // Skip Feed photo/video overlay inside Messenger/IG DM pages (Voice download lives cleanly inside the `⋮` menu!)
    if (location.pathname.startsWith('/messages') || location.pathname.startsWith('/direct')) {
      return null;
    }

    // 1. Video scan on dialog-scoped rawStack (NEVER let opaque Reels scrim/poster divs block finding <video>!)
    for (const el of rawStack) {
      if (el.id === 'metakit-dl-portal') continue;
      if (topDialog && !topDialog.contains(el)) break;
      const vidHolder = el.closest?.('[data-fbus-vid-url]');
      if (vidHolder && !vidHolder.closest('[role="log"]')) {
        const r = vidHolder.getBoundingClientRect();
        if (r.width >= 140 && r.height >= 100) {
          return {
            kind: 'video',
            el: vidHolder,
            url: vidHolder.getAttribute('data-fbus-vid-url'),
            id: vidHolder.getAttribute('data-fbus-vid-id') || '',
            hasAlbum: postHasMultipleMedia(vidHolder),
            label: 'Tải video',
          };
        }
      }
      if (el.tagName === 'VIDEO' && !el.closest('[role="log"]')) {
        const src = el.currentSrc || el.src || '';
        const r = el.getBoundingClientRect();
        if (r.width >= 140 && r.height >= 100) {
          const taggedUrl = el.getAttribute('data-fbus-vid-url') || '';
          if (!IS_INSTAGRAM && !taggedUrl && Date.now() - lastTagVideoPing > 300) {
            lastTagVideoPing = Date.now();
            window.postMessage({ source: MSG_SRC_ISO, type: 'TAG_VIDEOS_NOW' }, '*');
          }
          if (taggedUrl || /^https?:\/\//i.test(src) || IS_INSTAGRAM || src.startsWith('blob:') || /^\/(reel|reels|watch)\b/i.test(location.pathname)) {
            return {
              kind: 'video',
              el,
              url: taggedUrl || (/^https?:\/\//i.test(src) ? src : ''),
              id: el.getAttribute('data-fbus-vid-id') || '',
              hasAlbum: postHasMultipleMedia(el),
              label: 'Tải video',
            };
          }
        }
      }
    }

    // Build opaque-guarded stack for images & avatars (prevents background feed photos from bleeding through modals!)
    const stack = [];
    for (const el of rawStack) {
      if (el.id === 'metakit-dl-portal') continue;
      if (topDialog && !topDialog.contains(el)) break;
      stack.push(el);
      if (isOpaqueOccludingLayer(el)) break;
    }
    if (!stack.length) return null;

    // 2. Profile Avatar / Cover HD detection
    const profileHit = detectProfileAvatarOrCover(stack);
    if (profileHit) return profileHit;

    // If inside Facebook Photo Viewer with native top-right toolbar button already mounted, skip floating pill on that stage
    const hasPvToolbar = Boolean(document.querySelector('.fbus-pv-dl-btn'));

    // 3. Feed / Post / Comment / IG Images ONLY (strict allowlist -> never appears on "Gợi ý nhóm" / PYMK / nav cards!)
    for (const el of stack) {
      if (el.tagName !== 'IMG') continue;
      const src = el.currentSrc || el.src || '';
      if (!src) continue;
      const isCdn = IS_INSTAGRAM
        ? (src.includes('cdninstagram') || src.includes('fbcdn.net'))
        : src.includes('scontent');
      if (!isCdn) continue;
      if (el.closest('[role="banner"], [role="navigation"], [role="log"], [role="complementary"]')) continue;
      if (IS_INSTAGRAM) {
        if (!el.closest('article, [role="dialog"]') && !/^\/(p|reel)\//.test(location.pathname)) continue;
      } else {
        if (!el.closest('[role="article"], [role="dialog"]') && !location.pathname.startsWith('/photo')) continue;
        if (isFacebookSuggestionCard(el)) continue;
      }
      const r = el.getBoundingClientRect();
      if (r.width < 130 || r.height < 100) continue;
      if (hasPvToolbar && r.width > 320 && r.left < window.innerWidth * 0.78 && location.pathname.startsWith('/photo')) continue;
      if (isCircularAvatar(el)) continue;
      return {
        kind: 'image',
        el,
        url: src,
        id: '',
        hasAlbum: postHasMultipleMedia(el),
        label: 'Tải ảnh',
      };
    }

    return null;
  }

  let pointerRaf = null;
  let lastPointerPos = null;
  let scrollCooldownUntil = 0;
  let postScrollRecheckTimer = null;

  function refreshHoverAtLastPointer() {
    if (!lastPointerPos || !cachedSettings.showMediaDownloadButtons || floatPointerOverPill) return;
    if (Date.now() < scrollCooldownUntil) return;
    const hit = detectMediaUnderPointer(lastPointerPos.x, lastPointerPos.y);
    if (hit) {
      clearTimeout(floatHideTimer);
      ensureFloatingDownloadPortal();
      const changed = !floatTarget || floatTarget.el !== hit.el || floatTarget.url !== hit.url || floatTarget.kind !== hit.kind;
      floatTarget = hit;
      if (changed && floatPill.dataset.busy !== '1') {
        const tip = hit.label || (hit.kind === 'video' ? 'Tải video' : 'Tải ảnh');
        floatPill.setAttribute('data-tip', tip);
        floatPill.setAttribute('aria-label', tip);
      }
      positionFloatPill(hit);
    } else {
      scheduleHideFloatPill();
    }
  }

  function forceHideOnScroll() {
    scrollCooldownUntil = Date.now() + 260;
    floatPointerOverPill = false;
    clearTimeout(floatHideTimer);
    if (floatBar) {
      floatBar.classList.remove('visible');
      floatBar.style.transform = 'translate3d(-9999px, -9999px, 0) scale(0.94)';
    }
    floatTarget = null;
    // On Reels/Watch pages, wheel switches to the next video without moving the mouse -> re-probe once settled!
    if (/^\/(reel|reels|watch)\b/i.test(location.pathname)) {
      clearTimeout(postScrollRecheckTimer);
      postScrollRecheckTimer = setTimeout(refreshHoverAtLastPointer, 320);
    }
  }

  document.addEventListener('pointermove', (ev) => {
    if (!cachedSettings.showMediaDownloadButtons || floatPointerOverPill) return;
    if (Date.now() < scrollCooldownUntil) return;
    lastPointerPos = { x: ev.clientX, y: ev.clientY };
    if (pointerRaf) return;
    pointerRaf = requestAnimationFrame(() => {
      pointerRaf = null;
      refreshHoverAtLastPointer();
    });
  }, { passive: true });

  // Immediately hide & cooldown on scroll/wheel so buttons NEVER jump or drift during scroll!
  window.addEventListener('scroll', forceHideOnScroll, { passive: true, capture: true });
  window.addEventListener('wheel', forceHideOnScroll, { passive: true, capture: true });

  function attachToolbarDownloadButtons() {
    if (!cachedSettings.showMediaDownloadButtons) return;
    if (location.pathname.startsWith('/stories')) {
      attachStoryDownloadButton();
    }
    attachPhotoViewerDownloadButton();
  }

  let toolbarRafPending = false;
  function scheduleMediaDownloadScan() {
    if (!cachedSettings.showMediaDownloadButtons || toolbarRafPending) return;
    toolbarRafPending = true;
    requestAnimationFrame(() => {
      toolbarRafPending = false;
      try { attachToolbarDownloadButtons(); } catch {}
    });
  }

  // Zero-latency synchronous MutationObserver: injects Voice menu item, Story icon & Photo Viewer toolbar button
  // BEFORE the browser paints the first frame (zero pop-in / zero ms lag!).
  function startInstantUiObserver() {
    if (!document.body) {
      document.addEventListener('DOMContentLoaded', startInstantUiObserver, { once: true });
      return;
    }
    const obs = new MutationObserver((mutations) => {
      syncPrivacyBlurRouteAttr();
      if (!cachedSettings.showMediaDownloadButtons) return;
      let shouldCheckToolbars = false;
      const onStories = location.pathname.startsWith('/stories');

      for (const m of mutations) {
        if (m.type !== 'childList' || !m.addedNodes.length) continue;
        for (const node of m.addedNodes) {
          if (node.nodeType !== 1) continue;
          if (node.id === 'metakit-dl-portal' || node.classList?.contains('fbus-story-dl-btn') || node.classList?.contains('fbus-pv-dl-btn') || node.classList?.contains('fbus-ig-action-btn') || node.classList?.contains('fbus-voice-menuitem')) {
            continue;
          }
          // Instant 0ms injection for Messenger [role="menu"]!
          if (lastVoiceMenuCtx && (node.getAttribute('role') === 'menu' || node.querySelector?.('[role="menu"]'))) {
            injectVoiceMenuItemIfOpen(node);
          }
          // Instant 0ms injection for Story header controls!
          if (onStories) {
            attachStoryDownloadButton();
          }
          // Instant tagging when SPA mounts a <video> (e.g. clicking a Reel from Newsfeed without reload!)
          if (!IS_INSTAGRAM && (node.tagName === 'VIDEO' || node.querySelector?.('video'))) {
            if (Date.now() - lastTagVideoPing > 250) {
              lastTagVideoPing = Date.now();
              window.postMessage({ source: MSG_SRC_ISO, type: 'TAG_VIDEOS_NOW' }, '*');
            }
          }
          shouldCheckToolbars = true;
        }
      }
      if (shouldCheckToolbars) {
        attachPhotoViewerDownloadButton();
        scheduleMediaDownloadScan();
      }
    });
    obs.observe(document.body, { childList: true, subtree: true });
    attachToolbarDownloadButtons();
  }
  startInstantUiObserver();

  // Listen to MAIN-world messages
  window.addEventListener('message', (ev) => {
    if (ev.source !== window || !ev.data || ev.data.source !== MSG_SRC_MAIN) return;
    const { type, payload } = ev.data;
    if (type === 'BATCH') {
      sendBg({ type: 'INGEST_BATCH', payload }).then((res) => {
        if (res?.newlyUnsentIds?.length) {
          setTimeout(() => {
            window.postMessage({ source: MSG_SRC_ISO, type: 'RESCAN_DOM' }, '*');
          }, 260);
        }
      });
    } else if (type === 'E2EE_BLOB') {
      uploadE2EEBlob(payload).catch(() => {});
    } else if (type === 'UNSENT_ROWS_FOUND') {
      handleUnsentRows(payload).catch(() => {});
    } else if (type === 'MEDIA_DOM_UPDATED') {
      scheduleMediaDownloadScan();
    } else if (type === 'VOICE_URL_RESOLVED' && ev.data.reqId) {
      const fn = voiceResolveWaiters.get(ev.data.reqId);
      if (fn) {
        voiceResolveWaiters.delete(ev.data.reqId);
        fn({ url: ev.data.url || '', mimeType: ev.data.mimeType || '' });
      }
    } else if (type === 'IG_MEDIA_RESOLVED' && ev.data.reqId) {
      const fn = igMediaWaiters.get(ev.data.reqId);
      if (fn) {
        igMediaWaiters.delete(ev.data.reqId);
        fn(ev.data.result || null);
      }
    } else if (type === 'VIDEOS_TAGGED' && ev.data.reqId) {
      const fn = videoTagWaiters.get(ev.data.reqId);
      if (fn) {
        videoTagWaiters.delete(ev.data.reqId);
        fn();
      }
    } else if (type === 'ALBUM_MEDIA_RESOLVED' && ev.data.reqId) {
      const fn = albumWaiters.get(ev.data.reqId);
      if (fn) {
        albumWaiters.delete(ev.data.reqId);
        fn(ev.data.items || []);
      }
    } else if (type === 'PROFILE_AVATAR_RESOLVED' && ev.data.reqId) {
      const fn = avatarWaiters.get(ev.data.reqId);
      if (fn) {
        avatarWaiters.delete(ev.data.reqId);
        fn(ev.data.result || null);
      }
    }
  });

  function unmountAllInlineRecoveredCards() {
    document.querySelectorAll('.fbus-inline-host').forEach((host) => host.remove());
    document.querySelectorAll('[data-fbus-orig-hidden="1"]').forEach((el) => {
      el.style.removeProperty('display');
      el.removeAttribute('data-fbus-orig-hidden');
    });
    document.querySelectorAll('[data-fbus-edited="1"], [data-fbus-mid]').forEach((el) => {
      el.style.removeProperty('font-style');
      el.removeAttribute('data-fbus-edited');
      el.removeAttribute('data-fbus-mid');
      el.removeAttribute('data-fbus-slot');
    });
    cleanupDetachedCards();
  }

  function applyLiveSettings(nextSettings, { isBoot = false } = {}) {
    if (!nextSettings) return;
    const prevShowInline = cachedSettings.showInlineRecovered;
    cachedSettings = nextSettings;
    applyPrivacyBlurState(nextSettings.privacyBlur);
    if (!nextSettings.showMediaDownloadButtons) {
      hideFloatPillNow();
      document.querySelectorAll('.fbus-story-dl-btn, .fbus-pv-dl-btn').forEach((el) => el.remove());
    } else {
      scheduleMediaDownloadScan();
    }
    if (!nextSettings.enabled || !nextSettings.showInlineRecovered) {
      unmountAllInlineRecoveredCards();
    } else if (!isBoot && !prevShowInline && nextSettings.showInlineRecovered) {
      window.postMessage({ source: MSG_SRC_ISO, type: 'RESCAN_DOM' }, '*');
    }
    window.postMessage({ source: MSG_SRC_ISO, type: 'SYNC_SETTINGS', settings: nextSettings }, '*');
  }

  // Listen for commands from Service Worker (settings updates, manual auto-fetch trigger)
  try {
    chrome.runtime.onMessage.addListener((msg) => {
      if (!msg || !msg.type) return;
      if (msg.type === 'SETTINGS_UPDATED' && msg.settings) {
        applyLiveSettings(msg.settings, { isBoot: false });
      } else if (msg.type === 'TRIGGER_FETCH_MORE') {
        window.postMessage({ source: MSG_SRC_ISO, type: 'TRIGGER_FETCH_MORE' }, '*');
      }
    });
  } catch {}

  // Load initial settings & sync to inject.js
  sendBg({ type: 'GET_SETTINGS' }).then((s) => {
    if (s) applyLiveSettings(s, { isBoot: true });
  });
})();
