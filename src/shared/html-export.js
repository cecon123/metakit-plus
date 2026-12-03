// Self-contained offline HTML conversation exporter (Messenger Dark/Light + Warm Amber unsent bubbles + search)

import {
  buildMessengerThreadUrl,
  formatBytes,
  formatDuration,
  formatTimestamp,
  getAttachmentFallbackUrl,
  getMeaningfulEditHistory,
  isRenderableAttachment,
} from './constants.js';
import { getMediaBlob } from './db.js';

const MAX_INLINE_VIDEO_BYTES = 12 * 1024 * 1024; // 12MB cap for inline video data URIs to keep HTML snappy

function escHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function blobToDataUri(blob, fallbackMime = 'application/octet-stream') {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(typeof reader.result === 'string' ? reader.result : '');
    reader.onerror = () => reject(reader.error);
    const typed = blob.type ? blob : new Blob([blob], { type: fallbackMime });
    reader.readAsDataURL(typed);
  });
}

export async function buildConversationHtml({ thread, items }) {
  const platform = thread.platform || 'facebook';
  const threadUrl = buildMessengerThreadUrl(thread.threadKey, thread.transportKey, platform);
  const exportedAt = formatTimestamp(Date.now());
  const dataUriCache = new Map();

  async function resolveDataUri(blobKey, maxBytes = 25 * 1024 * 1024) {
    if (!blobKey) return null;
    if (dataUriCache.has(blobKey)) return dataUriCache.get(blobKey);
    try {
      const rec = await getMediaBlob(blobKey);
      if (!rec?.blob || rec.blob.size > maxBytes) {
        dataUriCache.set(blobKey, null);
        return null;
      }
      const uri = await blobToDataUri(rec.blob, rec.mimeType || rec.blob.type);
      const val = { uri, mimeType: rec.mimeType || rec.blob.type, size: rec.blob.size };
      dataUriCache.set(blobKey, val);
      return val;
    } catch {
      dataUriCache.set(blobKey, null);
      return null;
    }
  }

  const rowsHtml = [];
  let lastTs = 0;

  for (const { message, attachments = [], sender } of items) {
    const ts = Number(message.timestampMs) || 0;
    if (!lastTs || Math.abs(ts - lastTs) > 15 * 60_000) {
      rowsHtml.push(`<div class="date-sep">${escHtml(formatTimestamp(ts))}</div>`);
    }
    lastTs = ts;

    const dir = message.isOutgoing ? 'out' : 'in';
    const unsentCls = message.isUnsent ? ' unsent' : '';
    const senderName = message.isOutgoing ? 'Bạn' : (sender?.name || thread.name || 'Người dùng');

    const parts = [];
    if (message.isUnsent) {
      const uTime = message.unsentTimestampMs ? ` lúc ${formatTimestamp(message.unsentTimestampMs)}` : '';
      parts.push(`<div class="unsent-tag">↺ Đã thu hồi${escHtml(uTime)}</div>`);
    }

    const visibleAtts = attachments.filter(isRenderableAttachment);

    if (message.text) {
      parts.push(`<div class="bubble">${escHtml(message.text)}</div>`);
    } else if (!visibleAtts.length && message.isUnsent) {
      parts.push(`<div class="bubble muted">Tin nhắn đã thu hồi trước khi cài Metakit+</div>`);
    }

    for (const att of visibleAtts) {
      const cat = att.category || 'file';
      const fallbackUrl = getAttachmentFallbackUrl(att);
      const urlHtml = fallbackUrl ? ` · <a class="xma-link" href="${escHtml(fallbackUrl)}" target="_blank" rel="noopener noreferrer">Mở URL gốc ↗</a>` : '';
      if (cat === 'image' || cat === 'gif' || cat === 'sticker') {
        const media = await resolveDataUri(att.blobKey);
        if (media?.uri) {
          parts.push(`<div class="media"><img class="${cat === 'sticker' ? 'sticker' : 'photo'}" src="${media.uri}" alt="${escHtml(att.filename || cat)}" loading="lazy" /></div>`);
        } else {
          parts.push(`<div class="file-card">🖼 ${escHtml(att.filename || 'Hình ảnh')} · Chưa có bản lưu cục bộ${urlHtml}</div>`);
        }
      } else if (cat === 'audio') {
        const media = await resolveDataUri(att.blobKey);
        const dur = att.playableDurationMs ? ` · ${formatDuration(att.playableDurationMs)}` : '';
        if (media?.uri) {
          parts.push(`<div class="audio-card"><audio controls src="${media.uri}"></audio><div class="sub">Tin nhắn thoại${escHtml(dur)} · ${escHtml(formatBytes(media.size))}</div></div>`);
        } else {
          parts.push(`<div class="file-card">🎙 Tin nhắn thoại${escHtml(dur)}${urlHtml}</div>`);
        }
      } else if (cat === 'video') {
        const vid = await resolveDataUri(att.blobKey, MAX_INLINE_VIDEO_BYTES);
        const poster = await resolveDataUri(att.previewBlobKey);
        if (vid?.uri) {
          parts.push(`<div class="media"><video controls preload="metadata" ${poster?.uri ? `poster="${poster.uri}"` : ''} src="${vid.uri}"></video></div>`);
        } else if (poster?.uri) {
          parts.push(`<div class="media"><img class="photo" src="${poster.uri}" alt="Video" /><div class="sub" style="padding:6px 10px">Video: ${escHtml(att.filename || 'clip.mp4')} (${escHtml(formatBytes(att.filesize))})${urlHtml}</div></div>`);
        } else {
          parts.push(`<div class="file-card">🎬 ${escHtml(att.filename || 'Video')} (${escHtml(formatBytes(att.filesize))})${urlHtml}</div>`);
        }
      } else if (cat === 'xma') {
        const img = await resolveDataUri(att.blobKey || att.previewBlobKey);
        const safeUrl = att.actionUrl && /^https?:\/\//i.test(att.actionUrl) ? att.actionUrl : '';
        parts.push(
          `<div class="xma">${img?.uri ? `<img class="photo" src="${img.uri}" alt="" loading="lazy" />` : ''}<div class="xma-body">${att.titleText ? `<div class="xma-title">${escHtml(att.titleText)}</div>` : ''}${att.subtitleText ? `<div class="sub">${escHtml(att.subtitleText)}</div>` : ''}${safeUrl ? `<a class="xma-link" href="${escHtml(safeUrl)}" target="_blank" rel="noopener noreferrer">${escHtml(safeUrl)}</a>` : ''}</div></div>`
        );
      } else {
        parts.push(`<div class="file-card">📄 ${escHtml(att.filename || 'Tệp đính kèm')}${att.filesize ? ` · ${escHtml(formatBytes(att.filesize))}` : ''}${urlHtml}</div>`);
      }
    }

    const meaningfulEdits = getMeaningfulEditHistory(message);
    if (meaningfulEdits.length) {
      const hist = meaningfulEdits.map((e) => `"${e.text}"`).join(' → ');
      parts.push(`<div class="edit-note">Trước khi sửa: ${escHtml(hist)}</div>`);
    }

    const searchAttr = escHtml([message.text || '', senderName, ...attachments.map((a) => `${a.filename || ''} ${a.titleText || ''}`)].join(' ').toLowerCase());
    rowsHtml.push(
      `<article class="row ${dir}${unsentCls}" data-unsent="${message.isUnsent ? '1' : '0'}" data-q="${searchAttr}">` +
        `<div class="col">${!message.isOutgoing ? `<div class="sender">${escHtml(senderName)}</div>` : ''}${parts.join('')}</div>` +
      `</article>`
    );
  }

  return `<!doctype html>
<html lang="vi" data-theme="dark">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width,initial-scale=1" />
<title>${escHtml(thread.name)} — Metakit+ Export</title>
<style>
:root,[data-theme="dark"]{color-scheme:dark;--bg:#1C1C1D;--surface:#242526;--input:#3A3B3C;--text:#E4E6EB;--sec:#B0B3B8;--div:rgba(255,255,255,.1);--in:#303030;--out:#0866FF;--link:#70B2FF;--amber:#F5BC62;--amber-bg:rgba(245,188,98,.13);--amber-bd:rgba(245,188,98,.46);}
[data-theme="light"]{color-scheme:light;--bg:#F0F2F5;--surface:#FFFFFF;--input:#F0F2F5;--text:#050505;--sec:#65676B;--div:rgba(0,0,0,.1);--in:#F0F0F0;--out:#0866FF;--link:#0052D9;--amber:#9A4800;--amber-bg:rgba(217,119,6,.09);--amber-bd:rgba(180,83,9,.38);}
*{box-sizing:border-box;margin:0;padding:0;}
body{font-family:"Segoe UI",system-ui,-apple-system,sans-serif;background:var(--bg);color:var(--text);font-size:15px;line-height:1.4;}
.topbar{position:sticky;top:0;z-index:10;background:var(--surface);border-bottom:1px solid var(--div);padding:12px 18px;display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:12px;}
.title{font-size:16px;font-weight:700;}
.meta{font-size:12.5px;color:var(--sec);}
.tools{display:flex;align-items:center;gap:8px;flex-wrap:wrap;}
.tools input{height:34px;padding:0 12px;border-radius:999px;border:0;background:var(--input);color:var(--text);font-size:13.5px;outline:none;width:220px;}
.btn{height:34px;padding:0 12px;border-radius:999px;border:0;background:var(--input);color:var(--text);font-size:13px;font-weight:600;cursor:pointer;}
.btn.active{background:rgba(8,102,255,.22);color:var(--link);}
.stream{max-width:820px;margin:18px auto 48px;padding:16px 18px;background:var(--surface);border-radius:14px;display:flex;flex-direction:column;gap:8px;}
.date-sep{text-align:center;font-size:12px;color:var(--sec);padding:12px 0 4px;}
.row{display:flex;width:100%;}
.row.out{justify-content:flex-end;}
.row.in{justify-content:flex-start;}
.row.hidden{display:none;}
.col{max-width:74%;display:flex;flex-direction:column;gap:3px;}
.row.out .col{align-items:flex-end;}
.row.in .col{align-items:flex-start;}
.sender{font-size:11.5px;color:var(--sec);margin-left:10px;}
.unsent-tag{font-size:11.5px;font-weight:600;color:var(--amber);margin:0 6px;}
.bubble{padding:8px 13px;border-radius:18px;white-space:pre-wrap;word-break:break-word;background:var(--in);}
.row.out .bubble{background:var(--out);color:#FFF;}
.row.unsent .bubble{background:var(--amber-bg);color:var(--text);border:1.5px dashed var(--amber-bd);}
.bubble.muted{font-style:italic;color:var(--sec);background:transparent;border:1px solid var(--div);}
.media,.xma,.audio-card,.file-card{border-radius:14px;overflow:hidden;background:var(--input);border:1px solid var(--div);max-width:340px;}
.photo{display:block;max-width:100%;max-height:360px;object-fit:contain;}
.sticker{display:block;width:120px;height:120px;object-fit:contain;padding:6px;}
video{display:block;max-width:100%;max-height:320px;background:#000;}
.audio-card{padding:8px 10px;}
.audio-card audio{width:250px;max-width:100%;height:34px;display:block;}
.file-card{padding:9px 12px;font-size:13.5px;}
.xma-body{padding:8px 11px;}
.xma-title{font-weight:600;font-size:14px;}
.xma-link{color:var(--link);font-size:12.5px;word-break:break-all;text-decoration:none;}
.xma-link:hover{text-decoration:underline;}
.sub,.edit-note{font-size:12px;color:var(--sec);}
.edit-note{background:var(--input);padding:5px 10px;border-radius:10px;}
</style>
</head>
<body>
<header class="topbar">
  <div>
    <div class="title">${escHtml(thread.name)}</div>
    <div class="meta">${escHtml(platform === 'instagram' ? 'Instagram Direct' : 'Facebook Messenger')} · ${items.length} tin nhắn · Xuất bởi Metakit+ lúc ${escHtml(exportedAt)} · <a style="color:var(--link)" href="${escHtml(threadUrl)}" target="_blank" rel="noopener">Mở gốc</a></div>
  </div>
  <div class="tools">
    <input id="q" type="search" placeholder="Tìm trong đoạn chat..." />
    <button id="onlyUnsent" class="btn">Chỉ tin thu hồi</button>
    <button id="themeBtn" class="btn">Đổi Sáng/Tối</button>
  </div>
</header>
<main class="stream">${rowsHtml.join('\n')}</main>
<script>
const q=document.getElementById('q'),u=document.getElementById('onlyUnsent'),t=document.getElementById('themeBtn'),rows=[...document.querySelectorAll('.row')];
let unsentOnly=false;
function filter(){const s=q.value.trim().toLowerCase();rows.forEach(r=>{const ok=(!unsentOnly||r.dataset.unsent==='1')&&(!s||(r.dataset.q||'').includes(s));r.classList.toggle('hidden',!ok);});}
q.addEventListener('input',filter);
u.addEventListener('click',()=>{unsentOnly=!unsentOnly;u.classList.toggle('active',unsentOnly);filter();});
t.addEventListener('click',()=>{const d=document.documentElement;d.dataset.theme=d.dataset.theme==='light'?'dark':'light';});
</script>
</body>
</html>`;
}
