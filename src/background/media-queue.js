import {
  ATTACHMENT_CATEGORY,
  parseDashManifestUrls,
} from '../shared/constants.js';
import {
  getSettings,
  hasMediaBlob,
  linkAttachmentBlob,
  linkStickerBlobToMessage,
  pruneStorageIfNeeded,
  saveMediaBlob,
} from '../shared/db.js';

const MAX_CONCURRENT = 2;
const FETCH_TIMEOUT_MS = 30_000;
const PRUNE_INTERVAL_SAVES = 20;

const inFlight = new Map(); // blobKey -> job
const knownSaved = new Set();
const queue = [];
let activeCount = 0;
let savesSincePrune = 0;

function categoryEnabled(category, settings) {
  switch (category) {
    case ATTACHMENT_CATEGORY.IMAGE:
      return settings.saveImages;
    case ATTACHMENT_CATEGORY.GIF:
      return settings.saveGifs;
    case ATTACHMENT_CATEGORY.STICKER:
      return settings.saveStickers;
    case ATTACHMENT_CATEGORY.VIDEO:
      return settings.saveVideos;
    case ATTACHMENT_CATEGORY.AUDIO:
      return settings.saveAudio;
    case ATTACHMENT_CATEGORY.FILE:
      return settings.saveFiles;
    case ATTACHMENT_CATEGORY.XMA:
      return settings.saveXmaThumbnails;
    default:
      return settings.saveFiles;
  }
}

function priorityForCategory(category) {
  // Higher number = fetched first (lightweight/critical assets before big videos)
  switch (category) {
    case ATTACHMENT_CATEGORY.STICKER:
      return 90;
    case ATTACHMENT_CATEGORY.IMAGE:
    case ATTACHMENT_CATEGORY.GIF:
      return 80;
    case ATTACHMENT_CATEGORY.AUDIO:
      return 75;
    case ATTACHMENT_CATEGORY.FILE:
      return 60;
    case ATTACHMENT_CATEGORY.XMA:
      return 40;
    case ATTACHMENT_CATEGORY.VIDEO:
      return 30;
    default:
      return 20;
  }
}

export function buildCandidateUrls(att, isPreview = false) {
  const urls = [];
  const push = (u) => {
    if (u && typeof u === 'string' && /^https?:\/\//i.test(u) && !urls.includes(u)) {
      urls.push(u);
    }
  };

  if (isPreview) {
    push(att.previewUrl);
    push(att.previewUrlFallback);
    push(att.imageUrl);
    return urls;
  }

  if (att.category === ATTACHMENT_CATEGORY.XMA) {
    push(att.previewUrl);
    push(att.imageUrl);
    push(att.previewUrlFallback);
    return urls;
  }

  // Primary playable URL (full image, video MP4, audio/voice clip, GIF, file download)
  push(att.playableUrl);
  push(att.playableUrlFallback);

  // DASH manifest video stream fallback if playableUrl is missing or expired
  if (att.dashManifest) {
    const dash = parseDashManifestUrls(att.dashManifest);
    if (dash?.videoUrl) push(dash.videoUrl);
  }

  // For images / stickers / GIFs where only previewUrl / imageUrl is populated
  if (
    att.category === ATTACHMENT_CATEGORY.IMAGE ||
    att.category === ATTACHMENT_CATEGORY.GIF ||
    att.category === ATTACHMENT_CATEGORY.STICKER
  ) {
    push(att.previewUrl);
    push(att.previewUrlFallback);
    push(att.imageUrl);
  }

  return urls;
}

async function fetchBlobWithLimit(url, maxBytes) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);

  try {
    const resp = await fetch(url, {
      credentials: 'include',
      signal: controller.signal,
    });
    if (!resp.ok) {
      throw new Error(`HTTP ${resp.status}`);
    }

    const contentLength = Number(resp.headers.get('content-length') || 0);
    if (contentLength > 0 && contentLength > maxBytes) {
      controller.abort();
      return { skippedTooLarge: true, size: contentLength };
    }

    const mimeType = (resp.headers.get('content-type') || '').split(';')[0].trim();
    // Avoid saving HTML login/error redirects as media files
    if (mimeType === 'text/html' || mimeType === 'application/xhtml+xml') {
      throw new Error('Unexpected HTML response');
    }

    if (!resp.body || typeof resp.body.getReader !== 'function') {
      const blob = await resp.blob();
      if (blob.size > maxBytes) return { skippedTooLarge: true, size: blob.size };
      return { blob, mimeType: mimeType || blob.type };
    }

    const reader = resp.body.getReader();
    const chunks = [];
    let received = 0;

    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      received += value.byteLength;
      if (received > maxBytes) {
        controller.abort();
        try { await reader.cancel(); } catch {}
        return { skippedTooLarge: true, size: received };
      }
      chunks.push(value);
    }

    const blob = new Blob(chunks, { type: mimeType || 'application/octet-stream' });
    return { blob, mimeType: mimeType || blob.type };
  } finally {
    clearTimeout(timer);
  }
}

export async function enqueueAttachments(attachments, { force = false } = {}) {
  if (!attachments || !attachments.length) return;
  const settings = await getSettings();
  if (!settings.enabled) return;
  // In Storage Saver Mode, skip pre-downloading binary blobs for normal Cloud/IG messages (URLs are already saved in DB).
  // When a message is actually unsent, service-worker calls enqueueAttachments(atts, { force: true }) immediately!
  if (settings.storageSaverMode && !force) return;

  const maxBytes = Math.max(1, Number(settings.maxFileSizeMB) || 50) * 1024 * 1024;

  for (const att of attachments) {
    if (!att || !att.id || !att.attachmentFbid) continue;
    if (!force && !categoryEnabled(att.category, settings)) continue;

    // Deduplicate stickers by sticker/fbid; other attachments by attachmentFbid
    const blobKey =
      att.category === ATTACHMENT_CATEGORY.STICKER
        ? `sticker:${att.attachmentFbid}`
        : `att:${att.attachmentFbid}`;

    const urls = buildCandidateUrls(att, false);
    if (urls.length > 0 && !att.blobKey) {
      // Skip oversized files upfront if filesize is known, but still try preview thumbnail for videos
      if (att.filesize > 0 && att.filesize > maxBytes) {
        await linkAttachmentBlob(att.id, '', { status: 'skipped_large' });
      } else {
        enqueueJob({
          blobKey,
          attachmentId: att.id,
          urls,
          mimeType: att.mimeType,
          filename: att.filename,
          isPreview: false,
          priority: priorityForCategory(att.category),
          maxBytes,
        });
      }
    }

    // For videos, also cache the lightweight preview poster thumbnail immediately
    if (att.category === ATTACHMENT_CATEGORY.VIDEO && !att.previewBlobKey) {
      const previewUrls = buildCandidateUrls(att, true);
      if (previewUrls.length > 0) {
        enqueueJob({
          blobKey: `prev:${att.attachmentFbid}`,
          attachmentId: att.id,
          urls: previewUrls,
          mimeType: 'image/jpeg',
          filename: '',
          isPreview: true,
          priority: 85,
          maxBytes: 5 * 1024 * 1024,
        });
      }
    }
  }
}

export async function enqueueStickerById(messageId, stickerId, urls) {
  if (!messageId || !stickerId || !urls?.length) return;
  const settings = await getSettings();
  if (!settings.enabled || !settings.saveStickers) return;
  const validUrls = urls.filter((u) => u && /^https?:\/\//i.test(u));
  if (!validUrls.length) return;

  // In Storage Saver Mode, still persist the sticker's URL on the attachment row so unsending can force-fetch or render it!
  if (settings.storageSaverMode) {
    await linkStickerBlobToMessage(messageId, stickerId, '', 'image/webp', validUrls[0]).catch(() => {});
    return;
  }

  const blobKey = `sticker:${stickerId}`;
  enqueueJob({
    blobKey,
    stickerLink: { messageId, stickerId, url: validUrls[0] },
    urls: validUrls,
    mimeType: 'image/webp',
    filename: `sticker_${stickerId}.webp`,
    isPreview: false,
    priority: 90,
    maxBytes: 10 * 1024 * 1024,
  });
}

function enqueueJob(job) {
  if (!job.urls || !job.urls.length) return;

  // If already known saved in this SW lifetime, just link it without re-fetching
  if (knownSaved.has(job.blobKey)) {
    linkSavedJob(job).catch(() => {});
    return;
  }

  // Deduplicate active/queued jobs for the exact same blobKey, while keeping secondary links
  const activeJob = inFlight.get(job.blobKey);
  if (activeJob) {
    if (job.attachmentId && !activeJob.extraLinks.includes(job.attachmentId)) {
      activeJob.extraLinks.push(job.attachmentId);
    }
    if (job.stickerLink) activeJob.stickerLinks.push(job.stickerLink);
    return;
  }

  const existingQueued = queue.find((q) => q.blobKey === job.blobKey);
  if (existingQueued) {
    if (job.attachmentId && !existingQueued.extraLinks.includes(job.attachmentId)) {
      existingQueued.extraLinks.push(job.attachmentId);
    }
    if (job.stickerLink) existingQueued.stickerLinks.push(job.stickerLink);
    return;
  }

  queue.push({
    ...job,
    extraLinks: job.attachmentId ? [job.attachmentId] : [],
    stickerLinks: job.stickerLink ? [job.stickerLink] : [],
  });
  // Keep highest priority at the end for O(1) pop
  queue.sort((a, b) => a.priority - b.priority);
  pumpQueue();
}

async function linkSavedJob(job, mimeType = '', size = 0) {
  const attIds = job.extraLinks?.length ? job.extraLinks : (job.attachmentId ? [job.attachmentId] : []);
  for (const attId of attIds) {
    await linkAttachmentBlob(attId, job.blobKey, {
      isPreview: job.isPreview,
      mimeType,
      size,
      status: 'saved',
    });
  }
  const sLinks = job.stickerLinks?.length ? job.stickerLinks : (job.stickerLink ? [job.stickerLink] : []);
  for (const s of sLinks) {
    await linkStickerBlobToMessage(s.messageId, s.stickerId, job.blobKey, mimeType || 'image/webp', s.url || '');
  }
}

function pumpQueue() {
  while (activeCount < MAX_CONCURRENT && queue.length > 0) {
    const job = queue.pop();
    if (!job || inFlight.has(job.blobKey)) continue;
    activeCount++;
    inFlight.set(job.blobKey, job);
    processJob(job)
      .catch(() => {})
      .finally(() => {
        inFlight.delete(job.blobKey);
        activeCount--;
        pumpQueue();
      });
  }
}

async function processJob(job) {
  // Check IndexedDB first to avoid redundant network requests across SW restarts
  if (await hasMediaBlob(job.blobKey)) {
    knownSaved.add(job.blobKey);
    await linkSavedJob(job);
    return;
  }

  let saved = false;
  let skippedLarge = false;

  for (const url of job.urls) {
    try {
      const res = await fetchBlobWithLimit(url, job.maxBytes);
      if (res.skippedTooLarge) {
        skippedLarge = true;
        break;
      }
      if (res.blob && res.blob.size > 0) {
        const finalMime = res.mimeType || job.mimeType || res.blob.type;
        await saveMediaBlob({
          blobKey: job.blobKey,
          blob: res.blob,
          mimeType: finalMime,
          filename: job.filename,
          isPreview: job.isPreview,
        });
        knownSaved.add(job.blobKey);
        await linkSavedJob(job, finalMime, res.blob.size);
        saved = true;
        break;
      }
    } catch {
      // Try next fallback URL silently
    }
  }

  if (!saved && skippedLarge) {
    for (const attId of job.extraLinks) {
      await linkAttachmentBlob(attId, '', { isPreview: job.isPreview, status: 'skipped_large' });
    }
  }

  if (saved) {
    savesSincePrune++;
    if (savesSincePrune >= PRUNE_INTERVAL_SAVES) {
      savesSincePrune = 0;
      const settings = await getSettings();
      const pruned = await pruneStorageIfNeeded(settings.maxStorageMB).catch(() => null);
      if (pruned?.prunedCount > 0) clearMemoryCaches();
    }
  }
}

export function clearMemoryCaches() {
  knownSaved.clear();
}
