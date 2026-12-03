// Shared constants & helpers (ES module for background + UI)

export const DB_NAME = 'fb_unsent_saver_v1';
export const DB_VERSION = 1;

// Exact MessagingAttachmentType enum verified from live Messenger ReStore
export const ATTACHMENT_TYPE = Object.freeze({
  NONE: 0,
  STICKER: 1,
  IMAGE: 2,
  ANIMATED_IMAGE: 3, // GIF
  VIDEO: 4,
  AUDIO: 5,
  FILE: 6,
  XMA: 7,
  EPHEMERAL_IMAGE: 8,
  EPHEMERAL_VIDEO: 9,
  SELFIE_STICKER: 10,
  SOUND_BITE: 12,
  CATALOG_ITEM: 13,
  POWER_UP: 14,
  THIRD_PARTY_STICKER: 15,
});

export const ATTACHMENT_CATEGORY = Object.freeze({
  STICKER: 'sticker',
  IMAGE: 'image',
  GIF: 'gif',
  VIDEO: 'video',
  AUDIO: 'audio',
  FILE: 'file',
  XMA: 'xma',
  OTHER: 'other',
});

export function getAttachmentCategory(typeNum, mimeType = '', filename = '') {
  const t = Number(typeNum);
  const mime = (mimeType || '').toLowerCase();
  const fname = (filename || '').toLowerCase();

  if (
    t === ATTACHMENT_TYPE.STICKER ||
    t === ATTACHMENT_TYPE.SELFIE_STICKER ||
    t === ATTACHMENT_TYPE.POWER_UP ||
    t === ATTACHMENT_TYPE.THIRD_PARTY_STICKER
  ) {
    return ATTACHMENT_CATEGORY.STICKER;
  }
  if (t === ATTACHMENT_TYPE.ANIMATED_IMAGE || mime === 'image/gif' || fname.endsWith('.gif')) {
    return ATTACHMENT_CATEGORY.GIF;
  }
  if (t === ATTACHMENT_TYPE.IMAGE || t === ATTACHMENT_TYPE.EPHEMERAL_IMAGE) {
    return ATTACHMENT_CATEGORY.IMAGE;
  }
  if (t === ATTACHMENT_TYPE.VIDEO || t === ATTACHMENT_TYPE.EPHEMERAL_VIDEO) {
    return ATTACHMENT_CATEGORY.VIDEO;
  }
  if (t === ATTACHMENT_TYPE.AUDIO || t === ATTACHMENT_TYPE.SOUND_BITE) {
    return ATTACHMENT_CATEGORY.AUDIO;
  }
  if (t === ATTACHMENT_TYPE.FILE) {
    return ATTACHMENT_CATEGORY.FILE;
  }
  if (t === ATTACHMENT_TYPE.XMA) {
    return ATTACHMENT_CATEGORY.XMA;
  }
  if (mime.startsWith('video/')) return ATTACHMENT_CATEGORY.VIDEO;
  if (mime.startsWith('audio/')) return ATTACHMENT_CATEGORY.AUDIO;
  if (mime.startsWith('image/')) return ATTACHMENT_CATEGORY.IMAGE;
  return ATTACHMENT_CATEGORY.OTHER;
}

export const DEFAULT_SETTINGS = Object.freeze({
  enabled: true,
  theme: 'system',        // 'system' | 'dark' | 'light'
  showInlineRecovered: true,
  showMediaDownloadButtons: true, // Download buttons for Voice, Stories, Posts & Comments
  blockSeen: false,       // Privacy: block read receipts on Messenger & Instagram Direct
  blockTyping: false,     // Privacy: hide typing indicators on Messenger & Instagram Direct
  anonymousStory: false,  // Privacy: prevent marking FB & IG Stories as seen
  privacyBlur: false,     // Privacy: blur chat list & messages (toggle via Alt+B)
  autoFetchEnabled: true,
  autoFetchPages: 3,      // Auto-fetch 3 older pages per open conversation without moving scroll
  saveImages: true,
  saveGifs: true,
  saveStickers: true,
  saveVideos: true,
  saveAudio: true,
  saveFiles: true,
  saveXmaThumbnails: true,
  maxFileSizeMB: 50,      // Skip auto-caching single files larger than 50MB
  maxStorageMB: 500,      // Auto-prune non-unsent media above 500MB
  storageSaverMode: false, // Only keep URLs for normal Cloud/IG messages; auto-fetch on unsend & prune E2EE non-unsent >24h
  notifyBadge: true,
});

// Detect Facebook Messenger vaulted/obfuscated text strings like "2001342802##1042309670AQ..."
export function isVaultedText(str) {
  return typeof str === 'string' && /^\d{6,}##\d{6,}/.test(str);
}

export function buildMessengerThreadUrl(threadKey, transportKey = '', platform = 'facebook') {
  const key = String(threadKey || '').trim();
  if (platform === 'instagram') {
    return key
      ? `https://www.instagram.com/direct/t/${encodeURIComponent(key)}/`
      : 'https://www.instagram.com/direct/inbox/';
  }
  if (!key) return 'https://www.facebook.com/messages/';
  const isE2ee = transportKey === 'WhatsApp';
  return isE2ee
    ? `https://www.facebook.com/messages/e2ee/t/${encodeURIComponent(key)}`
    : `https://www.facebook.com/messages/t/${encodeURIComponent(key)}`;
}

export function formatMessengerPath(threadKey, transportKey = '', platform = 'facebook') {
  const key = String(threadKey || '').trim();
  if (platform === 'instagram') {
    return key ? `/direct/t/${key}` : '/direct/inbox';
  }
  if (!key) return '/messages/';
  return transportKey === 'WhatsApp' ? `/messages/e2ee/t/${key}` : `/messages/t/${key}`;
}

export function formatRelativeTime(ms, nowMs = Date.now()) {
  const n = Number(ms);
  if (!n || Number.isNaN(n)) return '';
  const diff = Math.max(0, nowMs - n);
  if (diff < 60_000) return 'Vừa xong';
  const mins = Math.floor(diff / 60_000);
  if (mins < 60) return `${mins} phút`;
  const hrs = Math.floor(mins / 60);
  if (hrs < 24) return `${hrs} giờ`;
  const days = Math.floor(hrs / 24);
  if (days < 7) return `${days} ngày`;
  const d = new Date(n);
  return d.toLocaleDateString('vi-VN', { day: '2-digit', month: '2-digit' });
}

export function formatBreadcrumb(threadName, senderName, isOutgoing = false) {
  const t = (threadName || '').trim();
  const s = isOutgoing ? 'Bạn' : (senderName || '').trim();
  if (t && s) {
    if (!isOutgoing && t.toLowerCase() === s.toLowerCase()) return t;
    return `${t} › ${s}`;
  }
  return t || s || 'Cuộc trò chuyện';
}

const AVATAR_PALETTE = [
  '#2563EB', // Cobalt Blue
  '#0D9488', // Deep Teal
  '#059669', // Emerald
  '#B45309', // Warm Ochre
  '#C2410C', // Terracotta
  '#7C3AED', // Violet
  '#4F46E5', // Indigo
  '#BE185D', // Berry Rose
];

export function isValidHttpUrl(url) {
  return typeof url === 'string' && /^https?:\/\//i.test(url.trim());
}

export function isSystemNoticeText(text) {
  if (typeof text !== 'string') return false;
  const t = text.trim();
  if (!t) return false;
  return /^(Tin nhắn và cuộc gọi được bảo mật|Messages and calls are secured with end-to-end encryption|Đoạn chat này được mã hóa đầu cuối)/i.test(t);
}

// Reject Facebook's empty tombstone XMA attachments (e.g. type=7, descriptionText="Bạn đã xóa một tin nhắn", no url/media)
export function isRenderableAttachment(att) {
  if (!att) return false;
  if (att.category === 'xma' || Number(att.attachmentType) === 7) {
    return Boolean(att.blobKey || att.previewBlobKey || att.titleText || att.subtitleText || att.actionUrl);
  }
  return true;
}

// Collapse duplicate XMA link-preview children from ReStore's `attachment_items` (`<parentFbid>_item_0`)
// when the parent attachment already represents the same card (keeps genuinely distinct multi-slide items!).
export function deduplicateAttachments(atts = []) {
  const list = Array.isArray(atts) ? atts.filter(isRenderableAttachment) : [];
  if (list.length <= 1) return list;

  const byFbid = new Map();
  for (const a of list) {
    if (a.attachmentFbid) byFbid.set(String(a.attachmentFbid), a);
  }

  const out = [];
  const seenXmaTitles = new Map(); // normalized title -> index in out
  for (const a of list) {
    const fbid = String(a.attachmentFbid || '');
    const itemMatch = /^(.+)_item_(\d+)$/.exec(fbid);
    if (itemMatch) {
      const parent = byFbid.get(itemMatch[1]);
      if (parent && (a.category === 'xma' || parent.category === 'xma')) {
        const sameTitle =
          (a.titleText || '').trim().toLowerCase() === (parent.titleText || '').trim().toLowerCase();
        const noExtraMedia = !a.playableUrl && (!a.actionUrl || a.actionUrl === parent.actionUrl);
        if (sameTitle || (itemMatch[2] === '0' && noExtraMedia && !a.titleText)) {
          continue;
        }
      }
    }

    if (a.category === 'xma' && a.titleText) {
      const key = `${a.titleText.trim().toLowerCase()}`;
      if (seenXmaTitles.has(key)) {
        const prevIdx = seenXmaTitles.get(key);
        const prev = out[prevIdx];
        const score = (x) =>
          (x.actionUrl ? 4 : 0) +
          (x.subtitleText ? 2 : 0) +
          (x.blobKey || x.previewBlobKey ? 2 : 0) +
          (x.descriptionText ? 1 : 0);
        if (score(a) > score(prev)) {
          out[prevIdx] = a;
        }
        continue;
      }
      seenXmaTitles.set(key, out.length);
    }

    out.push(a);
  }
  return out;
}

// Best available remote https:// URL for an attachment when no local IndexedDB blob exists yet
export function getAttachmentFallbackUrl(att) {
  if (!att || typeof att !== 'object') return '';
  const candidates =
    att.category === 'xma'
      ? [att.actionUrl, att.previewUrl, att.imageUrl, att.previewUrlFallback]
      : [
          att.playableUrl,
          att.playableUrlFallback,
          att.previewUrl,
          att.previewUrlFallback,
          att.imageUrl,
          att.actionUrl,
        ];
  for (const u of candidates) {
    if (isValidHttpUrl(u)) return u.trim();
  }
  if (att.dashManifest) {
    const dash = parseDashManifestUrls(att.dashManifest);
    if (isValidHttpUrl(dash?.videoUrl)) return dash.videoUrl.trim();
  }
  return '';
}

// Ignore false-positive edits caused purely by trailing/leading whitespace trimming (e.g. "alo ae " -> "alo ae")
export function getMeaningfulEditHistory(msg) {
  const raw = Array.isArray(msg?.editHistory) ? msg.editHistory : [];
  if (!raw.length) return [];
  const curTrim = String(msg?.text || '').trim();
  const out = [];
  for (const item of raw) {
    const t = String(item?.text || '').trim();
    if (!t || t === curTrim) continue;
    if (out.length && out[out.length - 1].text.trim() === t) continue;
    out.push(item);
  }
  return out;
}

export function avatarColorForKey(key) {
  const str = String(key || '0');
  let h = 2166136261;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 16777619) >>> 0;
  }
  return AVATAR_PALETTE[h % AVATAR_PALETTE.length];
}

export function initialsForName(name) {
  const parts = String(name || '?').trim().split(/\s+/).filter(Boolean);
  if (!parts.length) return '?';
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return (parts[0][0] + parts[parts.length - 1][0]).toUpperCase();
}

export function formatBytes(bytes) {
  if (!bytes || bytes <= 0) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB'];
  const i = Math.min(Math.floor(Math.log(bytes) / Math.log(1024)), units.length - 1);
  const val = bytes / Math.pow(1024, i);
  return `${val >= 10 || i === 0 ? val.toFixed(0) : val.toFixed(1)} ${units[i]}`;
}

export function formatDuration(ms) {
  const totalSec = Math.max(0, Math.round((Number(ms) || 0) / 1000));
  const m = Math.floor(totalSec / 60);
  const s = totalSec % 60;
  return `${m}:${String(s).padStart(2, '0')}`;
}

export function formatTimestamp(ms) {
  const n = Number(ms);
  if (!n || Number.isNaN(n)) return '';
  const d = new Date(n);
  return d.toLocaleString('vi-VN', {
    hour: '2-digit',
    minute: '2-digit',
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
  });
}

export function extFromMime(mime) {
  const map = {
    'image/jpeg': 'jpg',
    'image/jpg': 'jpg',
    'image/png': 'png',
    'image/webp': 'webp',
    'image/gif': 'gif',
    'image/avif': 'avif',
    'video/mp4': 'mp4',
    'video/webm': 'webm',
    'video/quicktime': 'mov',
    'audio/mpeg': 'mp3',
    'audio/mp4': 'm4a',
    'audio/x-m4a': 'm4a',
    'audio/aac': 'aac',
    'audio/ogg': 'ogg',
    'audio/opus': 'ogg',
    'audio/webm': 'webm',
    'audio/wav': 'wav',
    'application/pdf': 'pdf',
    'application/zip': 'zip',
  };
  return map[(mime || '').split(';')[0].trim().toLowerCase()] || '';
}

export function extFromUrl(url) {
  if (!url || typeof url !== 'string') return '';
  try {
    const pathname = new URL(url).pathname;
    const m = /\.([a-z0-9]{2,5})$/i.exec(pathname);
    if (!m) return '';
    const ext = m[1].toLowerCase();
    const allowed = new Set(['jpg', 'jpeg', 'png', 'webp', 'gif', 'avif', 'mp4', 'webm', 'mov', 'mp3', 'm4a', 'aac', 'ogg', 'wav', 'pdf', 'zip']);
    if (!allowed.has(ext)) return '';
    return ext === 'jpeg' ? 'jpg' : ext;
  } catch {
    return '';
  }
}

export function sanitizeDownloadFilename(baseName, ext = 'bin') {
  const cleanBase = String(baseName || 'facebook_media')
    .normalize('NFC')
    .replace(/[<>:"/\\|?*\x00-\x1f]/g, '_')
    .replace(/\s+/g, '_')
    .replace(/_+/g, '_')
    .replace(/^[._]+|[._]+$/g, '')
    .slice(0, 80) || 'facebook_media';
  const cleanExt = String(ext || 'bin').replace(/[^a-z0-9]/gi, '').toLowerCase() || 'bin';
  if (cleanBase.toLowerCase().endsWith(`.${cleanExt}`)) return cleanBase;
  return `${cleanBase}.${cleanExt}`;
}

// Parse Facebook DASH XML manifest to extract highest-quality video/audio BaseURLs
export function parseDashManifestUrls(xml) {
  if (!xml || typeof xml !== 'string') return null;
  const reps = [];
  const repRegex = /<Representation\b([^>]*)>([\s\S]*?)<\/Representation>/gi;
  let match;
  while ((match = repRegex.exec(xml)) !== null) {
    const attrs = match[1];
    const body = match[2];
    const baseMatch = /<BaseURL[^>]*>([\s\S]*?)<\/BaseURL>/i.exec(body);
    if (!baseMatch) continue;
    const url = baseMatch[1]
      .trim()
      .replace(/&amp;/g, '&')
      .replace(/&lt;/g, '<')
      .replace(/&gt;/g, '>')
      .replace(/&quot;/g, '"');
    const mimeMatch = /mimeType=["']([^"']+)["']/i.exec(attrs);
    const bwMatch = /bandwidth=["'](\d+)["']/i.exec(attrs);
    const mime = (mimeMatch ? mimeMatch[1] : '').toLowerCase();
    const bandwidth = bwMatch ? Number(bwMatch[1]) : 0;
    const isAudio = mime.startsWith('audio/') || /audio/i.test(attrs);
    const isVideo = mime.startsWith('video/') || (!isAudio && /video/i.test(attrs));
    reps.push({ url, mime, bandwidth, isAudio, isVideo });
  }
  if (!reps.length) return null;
  const videos = reps.filter((r) => r.isVideo).sort((a, b) => b.bandwidth - a.bandwidth);
  const audios = reps.filter((r) => r.isAudio).sort((a, b) => b.bandwidth - a.bandwidth);
  return {
    videoUrl: videos[0]?.url || reps[0]?.url || null,
    audioUrl: audios[0]?.url || null,
  };
}
