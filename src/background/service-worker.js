import {
  extFromMime,
  extFromUrl,
  sanitizeDownloadFilename,
} from '../shared/constants.js';
import { buildZipBytes } from '../shared/zip.js';
import {
  clearAllData,
  clearNonUnsentCache,
  deleteMessageRecord,
  getAttachmentsForMessages,
  getMediaBlob,
  getMessagesBatch,
  getMessageWithAttachments,
  getSettings,
  getStats,
  hasMediaBlob,
  linkAttachmentBlob,
  pruneOldNonUnsentBlobs,
  pruneStorageIfNeeded,
  queryMessages,
  saveMediaBlob,
  saveSettings,
  upsertBatch,
} from '../shared/db.js';
import {
  clearMemoryCaches,
  enqueueAttachments,
  enqueueStickerById,
} from './media-queue.js';

const STREAM_CHUNK_SIZE = 1024 * 1024; // 1MB raw bytes (~1.33MB base64 per chunk)
const STORAGE_SAVER_GC_INTERVAL_MS = 30 * 60 * 1000;
const STORAGE_SAVER_MAX_AGE_MS = 24 * 60 * 60 * 1000;
let lastStorageSaverGcAt = 0;

function maybeRunStorageSaverGc(force = false) {
  const now = Date.now();
  if (!force && now - lastStorageSaverGcAt < STORAGE_SAVER_GC_INTERVAL_MS) return;
  lastStorageSaverGcAt = now;
  pruneOldNonUnsentBlobs(STORAGE_SAVER_MAX_AGE_MS)
    .then((r) => {
      if (r?.prunedCount > 0) clearMemoryCaches();
    })
    .catch(() => {});
}

// Update extension toolbar badge with total unsent count
async function refreshBadge() {
  try {
    const settings = await getSettings();
    if (!settings.enabled) {
      await chrome.action.setBadgeText({ text: 'OFF' });
      await chrome.action.setBadgeBackgroundColor({ color: '#64748b' });
      return;
    }
    if (!settings.notifyBadge) {
      await chrome.action.setBadgeText({ text: '' });
      return;
    }
    const stats = await getStats();
    const count = stats.unsentCount || 0;
    await chrome.action.setBadgeText({ text: count > 0 ? (count > 999 ? '999+' : String(count)) : '' });
    await chrome.action.setBadgeBackgroundColor({ color: '#D97706' });
    if (chrome.action.setBadgeTextColor) {
      await chrome.action.setBadgeTextColor({ color: '#FFFFFF' });
    }
  } catch {
    // Ignore badge update errors during SW startup
  }
}

chrome.runtime.onInstalled.addListener(() => {
  refreshBadge();
});

chrome.runtime.onStartup.addListener(() => {
  refreshBadge();
});

// Helper: ArrayBuffer -> base64 string (chunk-safe, no call-stack overflow)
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

async function broadcastToMessengerTabs(message) {
  try {
    const tabs = await chrome.tabs.query({
      url: [
        'https://www.facebook.com/*',
        'https://web.facebook.com/*',
        'https://www.messenger.com/*',
        'https://www.instagram.com/*',
      ],
    });
    let notified = 0;
    for (const tab of tabs) {
      if (!tab.id) continue;
      try {
        chrome.tabs.sendMessage(tab.id, message, () => {
          void chrome.runtime.lastError;
        });
        notified++;
      } catch {}
    }
    return notified;
  } catch {
    return 0;
  }
}

// One-shot JSON RPC handler
chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  handleMessage(msg, sender)
    .then((data) => sendResponse({ ok: true, data }))
    .catch((err) => sendResponse({ ok: false, error: err?.message || String(err) }));
  return true; // keep channel open for async response
});

async function handleMessage(msg) {
  if (!msg || !msg.type) return null;

  switch (msg.type) {
    case 'GET_SETTINGS':
      return getSettings();

    case 'SAVE_SETTINGS': {
      const next = await saveSettings(msg.settings || {});
      if (next.storageSaverMode) {
        maybeRunStorageSaverGc(true);
      }
      await refreshBadge();
      await broadcastToMessengerTabs({ type: 'SETTINGS_UPDATED', settings: next });
      try {
        chrome.runtime.sendMessage({ type: 'SETTINGS_UPDATED', settings: next }, () => {
          void chrome.runtime.lastError;
        });
      } catch {}
      return next;
    }

    case 'TRIGGER_AUTO_FETCH': {
      const count = await broadcastToMessengerTabs({ type: 'TRIGGER_FETCH_MORE' });
      return { tabsNotified: count };
    }

    case 'INGEST_BATCH': {
      const settings = await getSettings();
      if (!settings.enabled) return { skipped: true };

      const { messages = [], attachments = [], threads = [], contacts = [], stickers = [] } = msg.payload || {};
      const { newlyUnsentIds, savedAttachments } = await upsertBatch({
        messages,
        attachments,
        threads,
        contacts,
      });

      if (savedAttachments.length) {
        enqueueAttachments(savedAttachments).catch(() => {});
      }

      if (stickers.length) {
        for (const s of stickers) {
          if (s.messageId && s.stickerId && s.urls?.length) {
            enqueueStickerById(s.messageId, s.stickerId, s.urls).catch(() => {});
          }
        }
      }

      if (newlyUnsentIds.length) {
        // In Storage Saver Mode, immediately force-download media of newly unsent messages before CDN URLs expire!
        if (settings.storageSaverMode) {
          getAttachmentsForMessages(newlyUnsentIds)
            .then((atts) => {
              const missing = atts.filter((a) => !a.blobKey);
              if (missing.length) enqueueAttachments(missing, { force: true }).catch(() => {});
            })
            .catch(() => {});
        }
        refreshBadge();
      }

      if (settings.storageSaverMode) {
        maybeRunStorageSaverGc(false);
      }

      return { newlyUnsentIds };
    }

    case 'LOOKUP_MESSAGES': {
      const ids = Array.isArray(msg.messageIds) ? msg.messageIds : [];
      if (!ids.length) return {};
      return getMessagesBatch(ids);
    }

    case 'GET_MESSAGE_DETAIL':
      return getMessageWithAttachments(msg.messageId);

    case 'GET_STATS':
      return getStats();

    case 'REFRESH_BADGE':
      await refreshBadge();
      return { ok: true };

    case 'QUERY_MESSAGES':
      return queryMessages(msg.filters || {});

    case 'DELETE_MESSAGE': {
      await deleteMessageRecord(msg.messageId);
      await refreshBadge();
      return { deleted: true };
    }

    case 'PRUNE_CACHE': {
      await clearNonUnsentCache();
      clearMemoryCaches();
      await refreshBadge();
      return getStats();
    }

    case 'CLEAR_ALL': {
      await clearAllData();
      clearMemoryCaches();
      await refreshBadge();
      return getStats();
    }

    case 'OPEN_VAULT': {
      const params = [];
      if (msg.threadKey) params.push(`thread=${encodeURIComponent(msg.threadKey)}`);
      if (msg.messageId) params.push(`msg=${encodeURIComponent(msg.messageId)}`);
      const hash = params.length ? `#${params.join('&')}` : '';
      const url = chrome.runtime.getURL(`src/ui/vault.html${hash}`);
      await chrome.tabs.create({ url });
      return { opened: true };
    }

    case 'DOWNLOAD_MEDIA_URL': {
      const url = msg.url;
      if (!url || typeof url !== 'string' || !/^https?:\/\//i.test(url)) {
        throw new Error('Invalid media URL');
      }
      let ext = extFromMime(msg.mimeHint) || extFromUrl(url);
      if (!ext) {
        try {
          const head = await fetch(url, { method: 'HEAD', credentials: 'include' });
          if (head.ok) {
            ext = extFromMime(head.headers.get('content-type') || '');
          }
        } catch {}
      }
      if (!ext) ext = msg.fallbackExt || 'jpg';
      const filename = sanitizeDownloadFilename(msg.baseName || `metakit_${Date.now()}`, ext);
      try {
        const downloadId = await chrome.downloads.download({
          url,
          filename,
          saveAs: false,
        });
        return { downloadId, filename };
      } catch {
        // Retry with pure ASCII fallback filename in case OS/Chrome rejects a Unicode path
        const safeAscii = `metakit_${Date.now()}.${ext.replace(/[^a-z0-9]/gi, '') || 'bin'}`;
        const downloadId = await chrome.downloads.download({
          url,
          filename: safeAscii,
          saveAs: false,
        });
        return { downloadId, filename: safeAscii };
      }
    }

    default:
      return null;
  }
}

// Long-lived Port for chunked binary transfers (E2EE uploads from content.js + inline media reads)
chrome.runtime.onConnect.addListener((port) => {
  if (port.name !== 'fb-unsent-media') return;

  // Map<transferId, { meta, chunks: Uint8Array[], totalSize }>
  const uploads = new Map();

  port.onMessage.addListener(async (msg) => {
    try {
      if (msg.type === 'UPLOAD_START') {
        const settings = await getSettings();
        if (!settings.enabled) {
          port.postMessage({ type: 'UPLOAD_ACK', transferId: msg.transferId, skip: true });
          return;
        }
        const blobKey = msg.blobKey;
        const maxBytes = Math.max(1, Number(settings.maxFileSizeMB) || 50) * 1024 * 1024;
        if (msg.size > maxBytes) {
          port.postMessage({ type: 'UPLOAD_ACK', transferId: msg.transferId, skip: true });
          return;
        }
        if (await hasMediaBlob(blobKey)) {
          if (msg.attachmentId) {
            await linkAttachmentBlob(msg.attachmentId, blobKey, {
              isPreview: Boolean(msg.isPreview),
              mimeType: msg.mimeType,
              size: msg.size,
              status: 'saved',
            });
          }
          port.postMessage({ type: 'UPLOAD_ACK', transferId: msg.transferId, skip: true });
          return;
        }
        uploads.set(msg.transferId, {
          meta: msg,
          chunks: [],
          received: 0,
        });
        port.postMessage({ type: 'UPLOAD_ACK', transferId: msg.transferId, skip: false });
      } else if (msg.type === 'UPLOAD_CHUNK') {
        const entry = uploads.get(msg.transferId);
        if (!entry) return;
        const bytes = base64ToBytes(msg.data);
        entry.chunks.push(bytes);
        entry.received += bytes.byteLength;
      } else if (msg.type === 'UPLOAD_END') {
        const entry = uploads.get(msg.transferId);
        uploads.delete(msg.transferId);
        if (!entry) return;
        const { meta, chunks } = entry;
        const blob = new Blob(chunks, { type: meta.mimeType || 'application/octet-stream' });
        await saveMediaBlob({
          blobKey: meta.blobKey,
          blob,
          mimeType: meta.mimeType || blob.type,
          filename: meta.filename || '',
          isPreview: Boolean(meta.isPreview),
        });
        if (meta.attachmentId) {
          await linkAttachmentBlob(meta.attachmentId, meta.blobKey, {
            isPreview: Boolean(meta.isPreview),
            mimeType: meta.mimeType || blob.type,
            size: blob.size,
            status: 'saved',
          });
        }
        const settings = await getSettings();
        pruneStorageIfNeeded(settings.maxStorageMB)
          .then((r) => { if (r?.prunedCount > 0) clearMemoryCaches(); })
          .catch(() => {});
        port.postMessage({ type: 'UPLOAD_DONE', transferId: msg.transferId, ok: true });
      } else if (msg.type === 'READ_BLOB') {
        const rec = await getMediaBlob(msg.blobKey);
        if (!rec || !rec.blob) {
          port.postMessage({ type: 'READ_ERROR', reqId: msg.reqId, error: 'not_found' });
          return;
        }
        const buf = new Uint8Array(await rec.blob.arrayBuffer());
        const totalChunks = Math.max(1, Math.ceil(buf.byteLength / STREAM_CHUNK_SIZE));
        port.postMessage({
          type: 'READ_META',
          reqId: msg.reqId,
          mimeType: rec.mimeType || rec.blob.type || 'application/octet-stream',
          filename: rec.filename || '',
          size: buf.byteLength,
          totalChunks,
        });
        for (let i = 0; i < totalChunks; i++) {
          const slice = buf.subarray(i * STREAM_CHUNK_SIZE, (i + 1) * STREAM_CHUNK_SIZE);
          port.postMessage({
            type: 'READ_CHUNK',
            reqId: msg.reqId,
            index: i,
            data: bytesToBase64(slice),
          });
        }
        port.postMessage({ type: 'READ_END', reqId: msg.reqId });
      } else if (msg.type === 'BUILD_ALBUM_ZIP') {
        const items = Array.isArray(msg.items) ? msg.items.filter((x) => x && /^https?:\/\//i.test(x.url)) : [];
        if (!items.length) {
          port.postMessage({ type: 'READ_ERROR', reqId: msg.reqId, error: 'empty_album' });
          return;
        }
        const zipEntries = [];
        const CONCURRENCY = 4;
        let cursor = 0;
        const workers = Array.from({ length: Math.min(CONCURRENCY, items.length) }, async () => {
          while (cursor < items.length) {
            const idx = cursor++;
            const item = items[idx];
            try {
              const resp = await fetch(item.url, { credentials: 'include' });
              if (!resp.ok) continue;
              const mime = (resp.headers.get('content-type') || '').split(';')[0].trim();
              if (mime === 'text/html') continue;
              const ab = await resp.arrayBuffer();
              if (!ab.byteLength) continue;
              const ext = extFromMime(mime) || extFromUrl(item.url) || (item.kind === 'video' ? 'mp4' : 'jpg');
              zipEntries.push({
                order: idx,
                name: `${String(idx + 1).padStart(2, '0')}.${ext}`,
                data: new Uint8Array(ab),
              });
            } catch {}
          }
        });
        await Promise.all(workers);
        zipEntries.sort((a, b) => a.order - b.order);
        if (!zipEntries.length) {
          port.postMessage({ type: 'READ_ERROR', reqId: msg.reqId, error: 'fetch_failed' });
          return;
        }
        const zipBytes = buildZipBytes(zipEntries);
        const totalChunks = Math.max(1, Math.ceil(zipBytes.byteLength / STREAM_CHUNK_SIZE));
        port.postMessage({
          type: 'READ_META',
          reqId: msg.reqId,
          mimeType: 'application/zip',
          filename: msg.filename || 'album.zip',
          size: zipBytes.byteLength,
          totalChunks,
        });
        for (let i = 0; i < totalChunks; i++) {
          const slice = zipBytes.subarray(i * STREAM_CHUNK_SIZE, (i + 1) * STREAM_CHUNK_SIZE);
          port.postMessage({
            type: 'READ_CHUNK',
            reqId: msg.reqId,
            index: i,
            data: bytesToBase64(slice),
          });
        }
        port.postMessage({ type: 'READ_END', reqId: msg.reqId });
      }
    } catch (err) {
      if (msg.reqId) {
        try {
          port.postMessage({ type: 'READ_ERROR', reqId: msg.reqId, error: err?.message || 'err' });
        } catch {}
      }
    }
  });

  port.onDisconnect.addListener(() => {
    uploads.clear();
  });
});
