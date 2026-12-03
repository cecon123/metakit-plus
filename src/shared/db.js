import {
  DB_NAME,
  DB_VERSION,
  DEFAULT_SETTINGS,
  deduplicateAttachments,
  extFromMime,
  getMeaningfulEditHistory,
  isRenderableAttachment,
  isSystemNoticeText,
  isValidHttpUrl,
  isVaultedText,
} from './constants.js';
import { buildZipBlob, parseZipEntries } from './zip.js';

let dbPromise = null;

export function openDB() {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = (ev) => {
      const db = ev.target.result;

      if (!db.objectStoreNames.contains('messages')) {
        const s = db.createObjectStore('messages', { keyPath: 'messageId' });
        s.createIndex('threadKey', 'threadKey', { unique: false });
        s.createIndex('isUnsent', 'isUnsent', { unique: false });
        s.createIndex('timestampMs', 'timestampMs', { unique: false });
        s.createIndex('unsentTimestampMs', 'unsentTimestampMs', { unique: false });
        s.createIndex('threadTime', ['threadKey', 'timestampMs'], { unique: false });
      }

      if (!db.objectStoreNames.contains('attachments')) {
        const s = db.createObjectStore('attachments', { keyPath: 'id' });
        s.createIndex('messageId', 'messageId', { unique: false });
        s.createIndex('threadKey', 'threadKey', { unique: false });
        s.createIndex('blobKey', 'blobKey', { unique: false });
      }

      if (!db.objectStoreNames.contains('media_blobs')) {
        const s = db.createObjectStore('media_blobs', { keyPath: 'blobKey' });
        s.createIndex('savedAt', 'savedAt', { unique: false });
        s.createIndex('size', 'size', { unique: false });
      }

      if (!db.objectStoreNames.contains('threads')) {
        const s = db.createObjectStore('threads', { keyPath: 'threadKey' });
        s.createIndex('lastActivityMs', 'lastActivityMs', { unique: false });
      }

      if (!db.objectStoreNames.contains('contacts')) {
        db.createObjectStore('contacts', { keyPath: 'id' });
      }

      if (!db.objectStoreNames.contains('settings')) {
        db.createObjectStore('settings', { keyPath: 'key' });
      }
    };
    req.onsuccess = () => {
      const db = req.result;
      db.onversionchange = () => {
        db.close();
        dbPromise = null;
      };
      resolve(db);
    };
    req.onerror = () => {
      dbPromise = null;
      reject(req.error);
    };
  });
  return dbPromise;
}

function reqToPromise(req) {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

function txDone(tx) {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error || new Error('Transaction aborted'));
  });
}

// --- Settings ---

export async function getSettings() {
  const db = await openDB();
  const tx = db.transaction('settings', 'readonly');
  const row = await reqToPromise(tx.objectStore('settings').get('app'));
  return { ...DEFAULT_SETTINGS, ...(row?.value || {}) };
}

export async function saveSettings(partial) {
  const current = await getSettings();
  const next = { ...current, ...partial };
  const db = await openDB();
  const tx = db.transaction('settings', 'readwrite');
  tx.objectStore('settings').put({ key: 'app', value: next });
  await txDone(tx);
  return next;
}

// --- Core Merge Logic (NEVER loses original content when unsent or overwritten with empty!) ---

export function mergeMessageRecord(existing, incoming) {
  const now = Date.now();
  const incIsUnsent = Boolean(incoming.isUnsent);
  const wasUnsent = Boolean(existing?.isUnsent);
  const nextIsUnsent = wasUnsent || incIsUnsent;

  // Preserve original text if message becomes unsent or incoming text is cleared
  let text = existing?.text ?? null;
  let editHistory = existing?.editHistory ? [...existing.editHistory] : [];

  if (incoming.text && incoming.text.length > 0) {
    const incomingVaulted = isVaultedText(incoming.text);
    const existingVaulted = isVaultedText(existing?.text);

    // Upgrade previously stored vaulted/garbled text to clean plaintext without polluting editHistory
    if (existingVaulted && !incomingVaulted) {
      text = incoming.text;
    } else if (incomingVaulted && existing?.text && !existingVaulted) {
      // Never overwrite clean plaintext with vaulted text
      text = existing.text;
    } else if (existing?.text && existing.text.trim() !== incoming.text.trim() && !incIsUnsent && !existingVaulted && !incomingVaulted) {
      // Track real message edit history before updating text (ignore trailing-whitespace server trim!)
      const lastRecorded = editHistory[editHistory.length - 1]?.text;
      if ((lastRecorded || '').trim() !== existing.text.trim()) {
        editHistory.push({ text: existing.text, editedAt: now });
      }
      text = incoming.text;
    } else if (!existing?.text || (!incIsUnsent && !incomingVaulted)) {
      text = incoming.text;
    }
  }

  const stickerId = incoming.stickerId || existing?.stickerId || null;
  const replySnippet = incoming.replySnippet || existing?.replySnippet || null;
  const replySourceId = incoming.replySourceId || existing?.replySourceId || null;
  const replyMessageText = incoming.replyMessageText || existing?.replyMessageText || null;

  const merged = {
    messageId: incoming.messageId,
    offlineThreadingId: incoming.offlineThreadingId || existing?.offlineThreadingId || '',
    originalMessageId: incoming.originalMessageId || existing?.originalMessageId || '',
    platform: incoming.platform || existing?.platform || 'facebook',
    threadKey: incoming.threadKey || existing?.threadKey || '',
    senderId: incoming.senderId || existing?.senderId || '',
    timestampMs: Number(incoming.timestampMs) || Number(existing?.timestampMs) || now,
    text,
    stickerId,
    isAdminMessage: Boolean(incoming.isAdminMessage ?? existing?.isAdminMessage ?? false),
    isOutgoing: Boolean(incoming.isOutgoing ?? existing?.isOutgoing ?? false),
    transportKey: incoming.transportKey || existing?.transportKey || '',
    replySourceId,
    replySnippet,
    replyMessageText,
    editCount: Math.max(Number(incoming.editCount) || 0, Number(existing?.editCount) || 0),
    editHistory,
    isUnsent: nextIsUnsent ? 1 : 0, // numeric 0/1 so IndexedDB index works reliably!
    unsentTimestampMs: nextIsUnsent
      ? (Number(incoming.unsentTimestampMs) || Number(existing?.unsentTimestampMs) || now)
      : 0,
    hasOriginalContent: Boolean(
      (text && text.length > 0 && !isVaultedText(text)) ||
      stickerId ||
      existing?.hasAttachments ||
      incoming.hasAttachments
    ),
    hasAttachments: Boolean(existing?.hasAttachments || incoming.hasAttachments),
    lastSeenAliveAt: nextIsUnsent ? (existing?.lastSeenAliveAt || 0) : now,
    firstSeenAt: existing?.firstSeenAt || now,
    updatedAt: now,
  };

  const newlyUnsent = !wasUnsent && incIsUnsent;
  return { merged, newlyUnsent };
}

export function mergeAttachmentRecord(existing, incoming) {
  const now = Date.now();
  return {
    id: `${incoming.messageId}::${incoming.attachmentFbid}`,
    messageId: incoming.messageId,
    threadKey: incoming.threadKey || existing?.threadKey || '',
    attachmentFbid: incoming.attachmentFbid,
    attachmentType: incoming.attachmentType ?? existing?.attachmentType ?? 0,
    category: incoming.category || existing?.category || 'other',
    filename: incoming.filename || existing?.filename || '',
    filesize: Number(incoming.filesize) || Number(existing?.filesize) || 0,
    mimeType: incoming.mimeType || existing?.mimeType || '',
    playableUrl: incoming.playableUrl || existing?.playableUrl || '',
    playableUrlFallback: incoming.playableUrlFallback || existing?.playableUrlFallback || '',
    previewUrl: incoming.previewUrl || existing?.previewUrl || '',
    previewUrlFallback: incoming.previewUrlFallback || existing?.previewUrlFallback || '',
    imageUrl: incoming.imageUrl || existing?.imageUrl || '',
    dashManifest: incoming.dashManifest || existing?.dashManifest || '',
    playableDurationMs: Number(incoming.playableDurationMs) || Number(existing?.playableDurationMs) || 0,
    previewWidth: Number(incoming.previewWidth) || Number(existing?.previewWidth) || 0,
    previewHeight: Number(incoming.previewHeight) || Number(existing?.previewHeight) || 0,
    titleText: incoming.titleText || existing?.titleText || '',
    subtitleText: incoming.subtitleText || existing?.subtitleText || '',
    descriptionText: incoming.descriptionText || existing?.descriptionText || '',
    actionUrl: incoming.actionUrl || existing?.actionUrl || '',
    transportKey: incoming.transportKey || existing?.transportKey || '',
    blobKey: incoming.blobKey || existing?.blobKey || '',
    previewBlobKey: incoming.previewBlobKey || existing?.previewBlobKey || '',
    blobStatus: existing?.blobKey ? 'saved' : (incoming.blobStatus || existing?.blobStatus || 'pending'),
    savedAt: existing?.savedAt || now,
    updatedAt: now,
  };
}

// --- Batch Writes ---

export async function upsertBatch({ messages = [], attachments = [], threads = [], contacts = [] }) {
  const db = await openDB();
  const stores = [];
  if (messages.length || attachments.length) {
    stores.push('messages', 'attachments');
  }
  if (threads.length) stores.push('threads');
  if (contacts.length) stores.push('contacts');
  if (!stores.length) return { newlyUnsentIds: [], savedAttachments: [] };

  const tx = db.transaction(stores, 'readwrite');
  const newlyUnsentIds = [];
  const savedAttachments = [];

  if (messages.length) {
    const msgStore = tx.objectStore('messages');
    const attStore = stores.includes('attachments') ? tx.objectStore('attachments') : null;
    const threadTimeIdx = msgStore.index('threadTime');
    // Track messageIds explicitly seen as alive (non-unsent) in this exact batch so we NEVER steal them!
    const aliveInBatch = new Set(
      messages.filter((m) => m && m.messageId && !m.isUnsent).map((m) => m.messageId)
    );
    const now = Date.now();

    for (const incoming of messages) {
      if (!incoming?.messageId) continue;
      let existing = await reqToPromise(msgStore.get(incoming.messageId));

      // E2EE (WhatsApp) unsend creates a BRAND NEW messageId with the same (threadKey, timestampMs, senderId)!
      // Correlate back to the original message record (via originalMessageId from live delete->add, OR exact timestamp match for offline unsend).
      let supersededOldId = null;
      if (incoming.isUnsent && (!existing || !existing.hasOriginalContent)) {
        let orig = null;
        if (incoming.originalMessageId && incoming.originalMessageId !== incoming.messageId) {
          orig = await reqToPromise(msgStore.get(incoming.originalMessageId));
        }
        if (!orig && incoming.threadKey && incoming.timestampMs) {
          // Offline E2EE unsend fallback: ONLY exact timestamp match, and NEVER steal a message still alive in ReStore!
          const candidates = await reqToPromise(
            threadTimeIdx.getAll(IDBKeyRange.only([incoming.threadKey, Number(incoming.timestampMs)]))
          );
          const nonUnsent = candidates.filter(
            (c) =>
              c.messageId !== incoming.messageId &&
              !c.isUnsent &&
              !aliveInBatch.has(c.messageId) &&
              now - (c.lastSeenAliveAt || 0) > 10_000 &&
              (!incoming.senderId || !c.senderId || c.senderId === incoming.senderId) &&
              (c.text || c.stickerId || c.hasAttachments)
          );
          if (nonUnsent.length === 1) {
            orig = nonUnsent[0];
          }
        }
        if (orig) {
          existing = {
            ...orig,
            messageId: incoming.messageId,
            originalMessageId: orig.messageId,
            isUnsent: existing?.isUnsent || 0,
            unsentTimestampMs: existing?.unsentTimestampMs || 0,
          };
          supersededOldId = orig.messageId;
        }
      }

      // Replace stale optimistic message (same offlineThreadingId — whether messageId === offlineThreadingId or IG client temp id!)
      if (!supersededOldId && !incoming.isUnsent && incoming.offlineThreadingId) {
        let optRow =
          incoming.messageId !== incoming.offlineThreadingId
            ? await reqToPromise(msgStore.get(incoming.offlineThreadingId))
            : null;
        if (!optRow && incoming.threadKey) {
          const threadRows = await reqToPromise(
            msgStore.index('threadKey').getAll(IDBKeyRange.only(incoming.threadKey))
          );
          optRow = threadRows.find(
            (r) => r.messageId !== incoming.messageId && r.offlineThreadingId === incoming.offlineThreadingId
          ) || null;
        }
        if (optRow && optRow.messageId !== incoming.messageId) {
          if (!existing) {
            existing = {
              ...optRow,
              messageId: incoming.messageId,
              isUnsent: 0,
              unsentTimestampMs: 0,
            };
          }
          supersededOldId = optRow.messageId;
        }
      }

      const { merged, newlyUnsent } = mergeMessageRecord(existing, incoming);
      msgStore.put(merged);
      if (newlyUnsent) newlyUnsentIds.push(merged.messageId);

      // Migrate attachments from superseded original messageId to the new unsent messageId
      if (supersededOldId && supersededOldId !== merged.messageId) {
        if (attStore) {
          const oldAtts = await reqToPromise(
            attStore.index('messageId').getAll(IDBKeyRange.only(supersededOldId))
          );
          for (const a of oldAtts) {
            const migrated = {
              ...a,
              id: `${merged.messageId}::${a.attachmentFbid}`,
              messageId: merged.messageId,
              updatedAt: Date.now(),
            };
            attStore.put(migrated);
            attStore.delete(a.id);
          }
          if (oldAtts.length > 0 && !merged.hasAttachments) {
            merged.hasAttachments = true;
            merged.hasOriginalContent = true;
            msgStore.put(merged);
          }
        }
        msgStore.delete(supersededOldId);
      }
    }
  }

  if (attachments.length) {
    const attStore = tx.objectStore('attachments');
    const msgStore = tx.objectStore('messages');
    for (const incoming of attachments) {
      if (!incoming?.messageId || !incoming?.attachmentFbid) continue;
      const id = `${incoming.messageId}::${incoming.attachmentFbid}`;
      const existing = await reqToPromise(attStore.get(id));
      const merged = mergeAttachmentRecord(existing, incoming);
      attStore.put(merged);
      savedAttachments.push(merged);

      // Mark parent message as having attachments if it already exists
      const parentMsg = await reqToPromise(msgStore.get(incoming.messageId));
      if (parentMsg && (!parentMsg.hasAttachments || !parentMsg.hasOriginalContent)) {
        parentMsg.hasAttachments = true;
        parentMsg.hasOriginalContent = true;
        msgStore.put(parentMsg);
      }
    }
  }

  if (threads.length) {
    const threadStore = tx.objectStore('threads');
    for (const t of threads) {
      if (!t?.threadKey) continue;
      const existing = await reqToPromise(threadStore.get(t.threadKey));
      const existingPids = Array.isArray(existing?.participantIds) ? existing.participantIds : [];
      const incomingPids = Array.isArray(t.participantIds) ? t.participantIds : (t.participantId ? [t.participantId] : []);
      const participantIds = Array.from(new Set([...existingPids, ...incomingPids].filter(Boolean)));
      const incomingAvatar = isValidHttpUrl(t.avatarUrl) ? t.avatarUrl : '';
      const existingAvatar = isValidHttpUrl(existing?.avatarUrl) ? existing.avatarUrl : '';
      threadStore.put({
        threadKey: t.threadKey,
        platform: t.platform || existing?.platform || 'facebook',
        name: t.name || existing?.name || '',
        avatarUrl: incomingAvatar || existingAvatar,
        threadType: t.threadType ?? existing?.threadType ?? 0,
        participantIds,
        lastActivityMs: Math.max(Number(t.lastActivityMs) || 0, Number(existing?.lastActivityMs) || 0),
        updatedAt: Date.now(),
      });
    }
  }

  if (contacts.length) {
    const contactStore = tx.objectStore('contacts');
    for (const c of contacts) {
      if (!c?.id) continue;
      const existing = await reqToPromise(contactStore.get(c.id));
      const incomingAvatar = isValidHttpUrl(c.avatarUrl) ? c.avatarUrl : '';
      const existingAvatar = isValidHttpUrl(existing?.avatarUrl) ? existing.avatarUrl : '';
      contactStore.put({
        id: c.id,
        name: c.name || existing?.name || '',
        firstName: c.firstName || existing?.firstName || '',
        avatarUrl: incomingAvatar || existingAvatar,
        updatedAt: Date.now(),
      });
    }
  }

  await txDone(tx);
  return { newlyUnsentIds, savedAttachments };
}

// --- Media Blob Operations ---

export async function hasMediaBlob(blobKey) {
  const db = await openDB();
  const tx = db.transaction('media_blobs', 'readonly');
  const key = await reqToPromise(tx.objectStore('media_blobs').getKey(blobKey));
  return key !== undefined;
}

export async function getMediaBlob(blobKey) {
  const db = await openDB();
  const tx = db.transaction('media_blobs', 'readonly');
  return reqToPromise(tx.objectStore('media_blobs').get(blobKey));
}

export async function saveMediaBlob({ blobKey, blob, mimeType, filename, isPreview = false }) {
  const db = await openDB();
  const tx = db.transaction('media_blobs', 'readwrite');
  tx.objectStore('media_blobs').put({
    blobKey,
    blob,
    mimeType: mimeType || blob.type || 'application/octet-stream',
    filename: filename || '',
    size: blob.size || 0,
    isPreview: Boolean(isPreview),
    savedAt: Date.now(),
  });
  await txDone(tx);
}

export async function linkAttachmentBlob(attachmentId, blobKey, { isPreview = false, mimeType = '', size = 0, status = 'saved' } = {}) {
  const db = await openDB();
  const tx = db.transaction('attachments', 'readwrite');
  const store = tx.objectStore('attachments');
  const existing = await reqToPromise(store.get(attachmentId));
  if (existing) {
    if (isPreview) {
      existing.previewBlobKey = blobKey;
    } else {
      existing.blobKey = blobKey;
      existing.blobStatus = status;
      if (mimeType && !existing.mimeType) existing.mimeType = mimeType;
      if (size && !existing.filesize) existing.filesize = size;
    }
    existing.updatedAt = Date.now();
    store.put(existing);
  }
  await txDone(tx);
}

export async function linkStickerBlobToMessage(messageId, stickerId, blobKey, mimeType = 'image/webp') {
  const db = await openDB();
  const id = `${messageId}::sticker_${stickerId}`;
  const tx = db.transaction(['attachments', 'messages'], 'readwrite');
  const attStore = tx.objectStore('attachments');
  const existing = await reqToPromise(attStore.get(id));
  const msg = await reqToPromise(tx.objectStore('messages').get(messageId));
  attStore.put(mergeAttachmentRecord(existing, {
    messageId,
    threadKey: msg?.threadKey || '',
    attachmentFbid: `sticker_${stickerId}`,
    attachmentType: 1,
    category: 'sticker',
    mimeType,
    blobKey,
    blobStatus: 'saved',
  }));
  if (msg) {
    msg.hasAttachments = true;
    msg.hasOriginalContent = true;
    tx.objectStore('messages').put(msg);
  }
  await txDone(tx);
}

// --- Smart Storage Quota Pruning (NEVER deletes blobs referenced by unsent messages!) ---

export async function pruneStorageIfNeeded(maxStorageMB = 500) {
  const maxBytes = Math.max(50, Number(maxStorageMB) || 500) * 1024 * 1024;
  const db = await openDB();

  // 1. Collect all blobKeys currently protected by unsent messages
  const protectedBlobKeys = new Set();
  const unsentMessageIds = new Set();

  await new Promise((resolve, reject) => {
    const tx = db.transaction(['messages', 'attachments'], 'readonly');
    const msgIdx = tx.objectStore('messages').index('isUnsent');
    const req = msgIdx.openKeyCursor(IDBKeyRange.only(1));
    req.onsuccess = () => {
      const cursor = req.result;
      if (cursor) {
        unsentMessageIds.add(cursor.primaryKey);
        cursor.continue();
      }
    };
    tx.oncomplete = resolve;
    tx.onerror = () => reject(tx.error);
  });

  if (unsentMessageIds.size > 0) {
    await new Promise((resolve, reject) => {
      const tx = db.transaction('attachments', 'readonly');
      const attStore = tx.objectStore('attachments');
      const req = attStore.openCursor();
      req.onsuccess = () => {
        const cursor = req.result;
        if (cursor) {
          const v = cursor.value;
          if (unsentMessageIds.has(v.messageId)) {
            if (v.blobKey) protectedBlobKeys.add(v.blobKey);
            if (v.previewBlobKey) protectedBlobKeys.add(v.previewBlobKey);
          }
          cursor.continue();
        }
      };
      tx.oncomplete = resolve;
      tx.onerror = () => reject(tx.error);
    });
  }

  // 2. Calculate total blob bytes & list pruneable blobs oldest-first
  let totalBytes = 0;
  const candidates = [];
  await new Promise((resolve, reject) => {
    const tx = db.transaction('media_blobs', 'readonly');
    const idx = tx.objectStore('media_blobs').index('savedAt');
    const req = idx.openCursor();
    req.onsuccess = () => {
      const cursor = req.result;
      if (cursor) {
        const v = cursor.value;
        const size = v.size || 0;
        totalBytes += size;
        if (!protectedBlobKeys.has(v.blobKey)) {
          candidates.push({ blobKey: v.blobKey, size });
        }
        cursor.continue();
      }
    };
    tx.oncomplete = resolve;
    tx.onerror = () => reject(tx.error);
  });

  if (totalBytes <= maxBytes || !candidates.length) {
    return { prunedCount: 0, freedBytes: 0, totalBytes };
  }

  // Target 85% of quota to avoid thrashing on every single media save
  const targetBytes = Math.floor(maxBytes * 0.85);
  const toDelete = [];
  let freedBytes = 0;
  for (const c of candidates) {
    if (totalBytes - freedBytes <= targetBytes) break;
    toDelete.push(c.blobKey);
    freedBytes += c.size;
  }

  if (toDelete.length) {
    const deletedSet = new Set(toDelete);
    const tx = db.transaction(['media_blobs', 'attachments'], 'readwrite');
    const blobStore = tx.objectStore('media_blobs');
    const attStore = tx.objectStore('attachments');
    for (const k of toDelete) blobStore.delete(k);
    // Clear stale blobKey/previewBlobKey references on attachments so Vault never renders broken tiles
    const allAtts = await reqToPromise(attStore.getAll());
    for (const a of allAtts) {
      let changed = false;
      if (a.blobKey && deletedSet.has(a.blobKey)) {
        a.blobKey = '';
        a.blobStatus = 'pruned';
        changed = true;
      }
      if (a.previewBlobKey && deletedSet.has(a.previewBlobKey)) {
        a.previewBlobKey = '';
        changed = true;
      }
      if (changed) {
        a.updatedAt = Date.now();
        attStore.put(a);
      }
    }
    await txDone(tx);
  }

  return { prunedCount: toDelete.length, freedBytes, totalBytes: totalBytes - freedBytes };
}

// Storage Saver Mode GC: delete non-unsent media_blobs older than maxAgeMs (default 24h)
// while ALWAYS keeping every unsent message's media blobs untouched!
export async function pruneOldNonUnsentBlobs(maxAgeMs = 24 * 60 * 60 * 1000) {
  const db = await openDB();
  const cutoff = Date.now() - Math.max(60_000, Number(maxAgeMs) || 86_400_000);

  const unsentMessageIds = new Set();
  const protectedBlobKeys = new Set();

  await new Promise((resolve, reject) => {
    const tx = db.transaction('messages', 'readonly');
    const req = tx.objectStore('messages').index('isUnsent').openCursor(IDBKeyRange.only(1));
    req.onsuccess = () => {
      const c = req.result;
      if (c) {
        unsentMessageIds.add(c.value.messageId);
        c.continue();
      }
    };
    tx.oncomplete = resolve;
    tx.onerror = () => reject(tx.error);
  });

  if (unsentMessageIds.size > 0) {
    await new Promise((resolve, reject) => {
      const tx = db.transaction('attachments', 'readonly');
      const req = tx.objectStore('attachments').openCursor();
      req.onsuccess = () => {
        const c = req.result;
        if (c) {
          const v = c.value;
          if (unsentMessageIds.has(v.messageId)) {
            if (v.blobKey) protectedBlobKeys.add(v.blobKey);
            if (v.previewBlobKey) protectedBlobKeys.add(v.previewBlobKey);
          }
          c.continue();
        }
      };
      tx.oncomplete = resolve;
      tx.onerror = () => reject(tx.error);
    });
  }

  const toDelete = [];
  let freedBytes = 0;
  await new Promise((resolve, reject) => {
    const tx = db.transaction('media_blobs', 'readonly');
    const req = tx.objectStore('media_blobs').index('savedAt').openCursor();
    req.onsuccess = () => {
      const c = req.result;
      if (c) {
        const v = c.value;
        if ((v.savedAt || 0) < cutoff && !protectedBlobKeys.has(v.blobKey)) {
          toDelete.push(v.blobKey);
          freedBytes += v.size || 0;
        }
        c.continue();
      }
    };
    tx.oncomplete = resolve;
    tx.onerror = () => reject(tx.error);
  });

  if (toDelete.length) {
    const deletedSet = new Set(toDelete);
    const tx = db.transaction(['media_blobs', 'attachments'], 'readwrite');
    const blobStore = tx.objectStore('media_blobs');
    const attStore = tx.objectStore('attachments');
    for (const k of toDelete) blobStore.delete(k);
    const allAtts = await reqToPromise(attStore.getAll());
    for (const a of allAtts) {
      let changed = false;
      if (a.blobKey && deletedSet.has(a.blobKey)) {
        a.blobKey = '';
        a.blobStatus = 'url_only';
        changed = true;
      }
      if (a.previewBlobKey && deletedSet.has(a.previewBlobKey)) {
        a.previewBlobKey = '';
        changed = true;
      }
      if (changed) {
        a.updatedAt = Date.now();
        attStore.put(a);
      }
    }
    await txDone(tx);
  }

  return { prunedCount: toDelete.length, freedBytes };
}

export async function getAttachmentsForMessages(messageIds = []) {
  if (!Array.isArray(messageIds) || !messageIds.length) return [];
  const db = await openDB();
  const tx = db.transaction('attachments', 'readonly');
  const idx = tx.objectStore('attachments').index('messageId');
  const out = [];
  for (const id of messageIds) {
    const rows = await reqToPromise(idx.getAll(IDBKeyRange.only(id)));
    for (const r of rows) out.push(r);
  }
  await txDone(tx);
  return out;
}

// --- Queries for Inline UI, Popup & Vault ---

export async function getMessageWithAttachments(messageId) {
  const db = await openDB();
  const tx = db.transaction(['messages', 'attachments', 'contacts', 'threads'], 'readonly');
  const msg = await reqToPromise(tx.objectStore('messages').get(messageId));
  if (!msg) return null;

  const atts = deduplicateAttachments(
    await reqToPromise(tx.objectStore('attachments').index('messageId').getAll(IDBKeyRange.only(messageId)))
  );
  const sender = msg.senderId
    ? await reqToPromise(tx.objectStore('contacts').get(msg.senderId))
    : null;
  const thread = msg.threadKey
    ? await reqToPromise(tx.objectStore('threads').get(msg.threadKey))
    : null;

  return { message: msg, attachments: atts, sender, thread };
}

export async function getMessagesBatch(messageIds) {
  const db = await openDB();
  const tx = db.transaction(['messages', 'attachments', 'contacts'], 'readonly');
  const msgStore = tx.objectStore('messages');
  const attIdx = tx.objectStore('attachments').index('messageId');
  const contactStore = tx.objectStore('contacts');

  const results = {};
  const senderCache = new Map();

  for (const id of messageIds) {
    const msg = await reqToPromise(msgStore.get(id));
    if (!msg) continue;
    const atts = deduplicateAttachments(await reqToPromise(attIdx.getAll(IDBKeyRange.only(id))));
    let sender = null;
    if (msg.senderId) {
      if (!senderCache.has(msg.senderId)) {
        senderCache.set(msg.senderId, await reqToPromise(contactStore.get(msg.senderId)));
      }
      sender = senderCache.get(msg.senderId);
    }
    results[id] = { message: msg, attachments: atts, sender };
  }
  return results;
}

export function hasRecoveredContent(msg, atts = null) {
  if (!msg) return false;
  if (typeof msg.text === 'string' && msg.text.trim().length > 0) return true;
  if (msg.stickerId) return true;
  if (Array.isArray(atts)) {
    return atts.some(isRenderableAttachment);
  }
  return Boolean(msg.hasAttachments);
}

// Collapse stale optimistic duplicates (same offlineThreadingId, or legacy IG optimistic send-echoes)
export function deduplicateMessages(rows) {
  if (!Array.isArray(rows) || rows.length <= 1) return rows || [];
  // 1. Pick canonical row per offlineThreadingId
  const bestByOtid = new Map();
  for (const m of rows) {
    if (!m?.offlineThreadingId) continue;
    const key = `${m.threadKey || ''}::${m.offlineThreadingId}`;
    const prev = bestByOtid.get(key);
    if (!prev) {
      bestByOtid.set(key, m);
      continue;
    }
    const prevConfirmed = prev.messageId !== prev.offlineThreadingId && !prev.isUnsent;
    const curConfirmed = m.messageId !== m.offlineThreadingId && !m.isUnsent;
    if (curConfirmed && !prevConfirmed) {
      bestByOtid.set(key, m);
    } else if (curConfirmed === prevConfirmed) {
      if (m.messageId !== m.offlineThreadingId && prev.messageId === prev.offlineThreadingId) {
        bestByOtid.set(key, m);
      } else if ((m.updatedAt || 0) > (prev.updatedAt || 0)) {
        bestByOtid.set(key, m);
      }
    }
  }

  // 2. Collect alive outgoing IG messages to drop legacy false-unsent optimistic echoes
  const aliveIgOut = rows.filter(
    (m) => m && m.platform === 'instagram' && m.isOutgoing && !m.isUnsent && m.text
  );

  return rows.filter((m) => {
    if (!m) return false;
    if (m.offlineThreadingId) {
      const winner = bestByOtid.get(`${m.threadKey || ''}::${m.offlineThreadingId}`);
      if (winner && winner.messageId !== m.messageId) return false;
    }
    if (m.platform === 'instagram' && m.isUnsent && m.isOutgoing && m.text) {
      const hasAliveTwin = aliveIgOut.some(
        (a) =>
          a.messageId !== m.messageId &&
          a.threadKey === m.threadKey &&
          a.text === m.text &&
          Math.abs((a.timestampMs || 0) - (m.timestampMs || 0)) <= 120_000
      );
      if (hasAliveTwin && Math.abs((m.unsentTimestampMs || m.timestampMs || 0) - (m.timestampMs || 0)) <= 120_000) {
        return false;
      }
    }
    return true;
  });
}

export async function getStats() {
  const db = await openDB();
  const tx = db.transaction(['messages', 'attachments', 'media_blobs', 'threads'], 'readonly');
  const allMsgs = deduplicateMessages(await reqToPromise(tx.objectStore('messages').getAll()));
  const allAtts = await reqToPromise(tx.objectStore('attachments').getAll());
  const attsByMsg = new Map();
  for (const a of allAtts) {
    let list = attsByMsg.get(a.messageId);
    if (!list) {
      list = [];
      attsByMsg.set(a.messageId, list);
    }
    list.push(a);
  }
  const totalMessages = allMsgs.length;
  const unsentCount = allMsgs.filter(
    (m) => m.isUnsent && hasRecoveredContent(m, attsByMsg.get(m.messageId) || [])
  ).length;
  const totalAttachments = allAtts.length;
  const totalThreads = await reqToPromise(tx.objectStore('threads').count());

  let blobCount = 0;
  let totalBlobBytes = 0;
  await new Promise((resolve, reject) => {
    const req = tx.objectStore('media_blobs').openCursor();
    req.onsuccess = () => {
      const c = req.result;
      if (c) {
        blobCount++;
        totalBlobBytes += c.value.size || 0;
        c.continue();
      }
    };
    tx.oncomplete = resolve;
    tx.onerror = () => reject(tx.error);
  });

  return { totalMessages, unsentCount, totalAttachments, totalThreads, blobCount, totalBlobBytes };
}

export async function queryMessages({
  onlyUnsent = true,
  onlyEdited = false,
  threadKey = '',
  category = '',
  search = '',
  limit = 100,
  offset = 0,
} = {}) {
  const db = await openDB();
  const tx = db.transaction(['messages', 'attachments', 'contacts', 'threads'], 'readonly');
  const msgStore = tx.objectStore('messages');
  const attStore = tx.objectStore('attachments');
  const contactsArr = await reqToPromise(tx.objectStore('contacts').getAll());
  const threadsArr = await reqToPromise(tx.objectStore('threads').getAll());

  const contactsMap = new Map(contactsArr.map((c) => [c.id, c]));
  const threadsMap = new Map(threadsArr.map((t) => [t.threadKey, t]));

  // Load matching messages sorted newest first (deduplicated against optimistic/IG echoes)
  const allMsgsRaw = await reqToPromise(msgStore.getAll());
  const allMsgsClean = deduplicateMessages(allMsgsRaw);
  let rows;
  if (onlyUnsent) {
    rows = allMsgsClean.filter((m) => m.isUnsent);
    rows.sort((a, b) => (b.unsentTimestampMs || b.timestampMs) - (a.unsentTimestampMs || a.timestampMs));
  } else if (threadKey) {
    rows = allMsgsClean.filter((m) => m.threadKey === threadKey);
    rows.sort((a, b) => b.timestampMs - a.timestampMs);
  } else {
    rows = [...allMsgsClean];
    rows.sort((a, b) => b.timestampMs - a.timestampMs);
  }

  // Group attachments by messageId in a single pass
  const allAtts = await reqToPromise(attStore.getAll());
  const attsByMsg = new Map();
  for (const a of allAtts) {
    let list = attsByMsg.get(a.messageId);
    if (!list) {
      list = [];
      attsByMsg.set(a.messageId, list);
    }
    list.push(a);
  }

  const q = (search || '').trim().toLowerCase();
  const filtered = [];

  for (const m of rows) {
    if (threadKey && m.threadKey !== threadKey) continue;
    if (onlyEdited && getMeaningfulEditHistory(m).length === 0) continue;

    const atts = deduplicateAttachments(attsByMsg.get(m.messageId) || []);
    // Never surface pre-install empty unsent tombstones (no text & no renderable attachments) in Popup/query lists
    if (m.isUnsent && !hasRecoveredContent(m, atts)) continue;
    if (category) {
      const hasCat = atts.some((a) => a.category === category);
      if (!hasCat) continue;
    }

    const sender = contactsMap.get(m.senderId) || null;
    const thread = threadsMap.get(m.threadKey) || null;

    if (q) {
      const haystack = [
        m.text || '',
        sender?.name || '',
        thread?.name || '',
        ...atts.map((a) => `${a.filename || ''} ${a.titleText || ''} ${a.actionUrl || ''}`),
      ]
        .join(' ')
        .toLowerCase();
      if (!haystack.includes(q)) continue;
    }

    filtered.push({ message: m, attachments: atts, sender, thread });
  }

  const total = filtered.length;
  const items = filtered.slice(offset, offset + limit);

  // Helper to resolve best display name & valid https:// avatar across thread, direct contact, ALL incoming senders & participants
  function resolveThreadIdentity(key, t, otherSenderIds = []) {
    const pids = Array.isArray(t?.participantIds) ? t.participantIds : [];
    const candidateIds = Array.from(new Set([key, ...otherSenderIds, ...pids].filter(Boolean)));
    const candidateContacts = candidateIds.map((id) => contactsMap.get(id)).filter(Boolean);
    const bestNameContact = candidateContacts.find((c) => c.name && c.name.trim());
    const bestAvatarContact = candidateContacts.find((c) => isValidHttpUrl(c.avatarUrl));
    const threadAvatar = isValidHttpUrl(t?.avatarUrl) ? t.avatarUrl : '';
    return {
      name: (t?.name && t.name.trim()) || bestNameContact?.name || `Cuộc trò chuyện ${key.slice(-6)}`,
      avatarUrl: threadAvatar || bestAvatarContact?.avatarUrl || '',
    };
  }

  // Build thread summary list for sidebar (with platform, transportKey, last preview & unsent counts)
  const allMsgsForThreads = allMsgsClean;
  const threadCounts = new Map();
  for (const m of allMsgsForThreads) {
    if (!m.threadKey) continue;
    let cur = threadCounts.get(m.threadKey);
    if (!cur) {
      cur = {
        count: 0,
        unsent: 0,
        edited: 0,
        latestMs: 0,
        platform: m.platform || 'facebook',
        transportKey: '',
        lastMessagePreview: '',
        lastMessageUnsent: false,
        lastMessageOutgoing: false,
        lastSenderId: '',
        otherSenderIds: new Set(),
      };
      threadCounts.set(m.threadKey, cur);
    }
    const mAttsForCount = (attsByMsg.get(m.messageId) || []).filter(isRenderableAttachment);
    cur.count++;
    if (m.isUnsent && hasRecoveredContent(m, mAttsForCount)) cur.unsent++;
    if (getMeaningfulEditHistory(m).length > 0) cur.edited++;
    if (m.transportKey && !cur.transportKey) cur.transportKey = m.transportKey;
    if (m.platform && cur.platform === 'facebook' && m.platform !== 'facebook') cur.platform = m.platform;
    if (!m.isOutgoing && m.senderId && m.senderId !== '0' && !isSystemNoticeText(m.text)) {
      cur.otherSenderIds.add(m.senderId);
    }

    const activityTs = Math.max(Number(m.timestampMs) || 0, Number(m.unsentTimestampMs) || 0);
    const isSys = isSystemNoticeText(m.text);
    // Prefer real message snippet over system E2EE notice when preview is already set
    if (activityTs >= cur.latestMs && (!isSys || !cur.lastMessagePreview)) {
      cur.latestMs = Math.max(cur.latestMs, activityTs);
      cur.lastMessageUnsent = Boolean(m.isUnsent);
      cur.lastMessageOutgoing = Boolean(m.isOutgoing);
      cur.lastSenderId = m.senderId || '';
      const mAtts = (attsByMsg.get(m.messageId) || []).filter(isRenderableAttachment);
      if (m.text) {
        cur.lastMessagePreview = m.text;
      } else if (mAtts.length) {
        const catLabels = {
          image: 'Đã gửi một ảnh',
          gif: 'Đã gửi một GIF',
          video: 'Đã gửi một video',
          audio: 'Đã gửi tin nhắn thoại',
          sticker: 'Đã gửi một nhãn dán',
          file: mAtts[0].filename || 'Đã gửi một tệp',
          xma: mAtts[0].titleText || 'Đã gửi một liên kết',
        };
        cur.lastMessagePreview = catLabels[mAtts[0].category] || 'Đã gửi tệp đính kèm';
      } else if (m.isUnsent) {
        cur.lastMessagePreview = 'Đã thu hồi một tin nhắn';
      } else {
        cur.lastMessagePreview = 'Đã gửi một tệp đính kèm';
      }
    } else if (activityTs > cur.latestMs) {
      cur.latestMs = activityTs;
    }
  }

  const threads = Array.from(threadCounts.entries())
    .map(([key, info]) => {
      const t = threadsMap.get(key);
      const identity = resolveThreadIdentity(key, t, Array.from(info.otherSenderIds));
      const lastSender = contactsMap.get(info.lastSenderId);
      return {
        threadKey: key,
        platform: t?.platform || info.platform || 'facebook',
        name: identity.name,
        avatarUrl: identity.avatarUrl,
        threadType: t?.threadType || 0,
        transportKey: info.transportKey,
        count: info.count,
        unsent: info.unsent,
        edited: info.edited,
        latestMs: info.latestMs,
        lastMessagePreview: info.lastMessagePreview,
        lastMessageUnsent: info.lastMessageUnsent,
        lastMessageOutgoing: info.lastMessageOutgoing,
        lastSenderFirstName: lastSender?.firstName || lastSender?.name?.split(' ')[0] || '',
      };
    })
    .sort((a, b) => b.latestMs - a.latestMs);

  return { items, total, threads };
}

export async function getThreadTimeline(
  threadKey,
  { onlyUnsent = false, onlyEdited = false, search = '' } = {}
) {
  const db = await openDB();
  const tx = db.transaction(['messages', 'attachments', 'contacts', 'threads'], 'readonly');
  const msgStore = tx.objectStore('messages');
  const attStore = tx.objectStore('attachments');
  const contactsArr = await reqToPromise(tx.objectStore('contacts').getAll());
  const contactsMap = new Map(contactsArr.map((c) => [c.id, c]));
  const threadRow = await reqToPromise(tx.objectStore('threads').get(threadKey));

  const rawAll = await reqToPromise(
    msgStore.index('threadKey').getAll(IDBKeyRange.only(threadKey))
  );
  const rawMsgs = deduplicateMessages(rawAll);
  rawMsgs.sort((a, b) => (a.timestampMs || 0) - (b.timestampMs || 0));

  const threadAtts = await reqToPromise(
    attStore.index('threadKey').getAll(IDBKeyRange.only(threadKey))
  );
  const attsByMsg = new Map();
  for (const a of threadAtts) {
    let list = attsByMsg.get(a.messageId);
    if (!list) {
      list = [];
      attsByMsg.set(a.messageId, list);
    }
    list.push(a);
  }

  let transportKey = '';
  let platform = threadRow?.platform || 'facebook';
  const otherSenderIds = new Set();
  const totalCount = rawMsgs.length;
  let totalUnsentCount = 0;
  const mediaAtts = [];
  const fileAtts = [];
  const linkAtts = [];

  const q = (search || '').trim().toLowerCase();
  const items = [];
  const unsentIndices = [];

  for (const m of rawMsgs) {
    if (m.transportKey && !transportKey) transportKey = m.transportKey;
    if (m.platform && platform === 'facebook' && m.platform !== 'facebook') platform = m.platform;
    if (!m.isOutgoing && m.senderId && m.senderId !== '0' && !isSystemNoticeText(m.text)) {
      otherSenderIds.add(m.senderId);
    }
    const atts = deduplicateAttachments(attsByMsg.get(m.messageId) || []);
    const isRecoveredUnsent = Boolean(m.isUnsent && hasRecoveredContent(m, atts));
    if (isRecoveredUnsent) totalUnsentCount++;

    for (const a of atts) {
      if (a.category === 'image' || a.category === 'gif' || a.category === 'video' || a.category === 'sticker') {
        mediaAtts.push({ att: a, message: m });
      } else if (a.category === 'file' || a.category === 'audio') {
        fileAtts.push({ att: a, message: m });
      } else if (a.category === 'xma' && (a.actionUrl || a.titleText)) {
        linkAtts.push({ att: a, message: m });
      }
    }

    if (onlyUnsent && !isRecoveredUnsent) continue;
    if (onlyEdited && getMeaningfulEditHistory(m).length === 0) continue;

    const sender = contactsMap.get(m.senderId) || null;
    if (q) {
      const hay = [
        m.text || '',
        sender?.name || '',
        ...atts.map((a) => `${a.filename || ''} ${a.titleText || ''} ${a.actionUrl || ''}`),
      ]
        .join(' ')
        .toLowerCase();
      if (!hay.includes(q)) continue;
    }

    if (isRecoveredUnsent) unsentIndices.push(items.length);
    items.push({ message: m, attachments: atts, sender });
  }

  mediaAtts.reverse();
  fileAtts.reverse();
  linkAtts.reverse();

  const pids = Array.isArray(threadRow?.participantIds) ? threadRow.participantIds : [];
  const candidateIds = Array.from(new Set([threadKey, ...otherSenderIds, ...pids].filter(Boolean)));
  const candidateContacts = candidateIds.map((id) => contactsMap.get(id)).filter(Boolean);
  const bestNameContact = candidateContacts.find((c) => c.name && c.name.trim());
  const bestAvatarContact = candidateContacts.find((c) => isValidHttpUrl(c.avatarUrl));
  const threadAvatar = isValidHttpUrl(threadRow?.avatarUrl) ? threadRow.avatarUrl : '';
  const thread = {
    threadKey,
    platform,
    name: (threadRow?.name && threadRow.name.trim()) || bestNameContact?.name || `Cuộc trò chuyện ${threadKey.slice(-6)}`,
    avatarUrl: threadAvatar || bestAvatarContact?.avatarUrl || '',
    threadType: threadRow?.threadType || 0,
    transportKey,
    totalCount,
    totalUnsentCount,
  };

  return { thread, items, unsentIndices, mediaAtts, fileAtts, linkAtts };
}

export async function deleteMessageRecord(messageId) {
  const db = await openDB();
  const tx = db.transaction(['messages', 'attachments', 'media_blobs'], 'readwrite');
  const attStore = tx.objectStore('attachments');
  const blobStore = tx.objectStore('media_blobs');
  tx.objectStore('messages').delete(messageId);
  const atts = await reqToPromise(
    attStore.index('messageId').getAll(IDBKeyRange.only(messageId))
  );
  const candidateBlobs = new Set();
  for (const a of atts) {
    if (a.blobKey) candidateBlobs.add(a.blobKey);
    if (a.previewBlobKey) candidateBlobs.add(a.previewBlobKey);
    attStore.delete(a.id);
  }
  // Remove orphaned blobs no longer referenced by any remaining attachment
  if (candidateBlobs.size > 0) {
    const remaining = await reqToPromise(attStore.getAll());
    for (const r of remaining) {
      if (r.blobKey) candidateBlobs.delete(r.blobKey);
      if (r.previewBlobKey) candidateBlobs.delete(r.previewBlobKey);
    }
    for (const k of candidateBlobs) {
      blobStore.delete(k);
    }
  }
  await txDone(tx);
}

export async function clearNonUnsentCache() {
  const db = await openDB();
  const unsentIds = new Set();
  const protectedBlobs = new Set();

  {
    const tx = db.transaction(['messages', 'attachments'], 'readonly');
    const unsentMsgs = await reqToPromise(
      tx.objectStore('messages').index('isUnsent').getAll(IDBKeyRange.only(1))
    );
    for (const m of unsentMsgs) unsentIds.add(m.messageId);
    const allAtts = await reqToPromise(tx.objectStore('attachments').getAll());
    for (const a of allAtts) {
      if (unsentIds.has(a.messageId)) {
        if (a.blobKey) protectedBlobs.add(a.blobKey);
        if (a.previewBlobKey) protectedBlobs.add(a.previewBlobKey);
      }
    }
  }

  const tx = db.transaction(['messages', 'attachments', 'media_blobs'], 'readwrite');
  const msgStore = tx.objectStore('messages');
  const attStore = tx.objectStore('attachments');
  const blobStore = tx.objectStore('media_blobs');

  const allMsgs = await reqToPromise(msgStore.getAll());
  for (const m of allMsgs) {
    if (!m.isUnsent) msgStore.delete(m.messageId);
  }
  const allAtts = await reqToPromise(attStore.getAll());
  for (const a of allAtts) {
    if (!unsentIds.has(a.messageId)) attStore.delete(a.id);
  }
  const allBlobKeys = await reqToPromise(blobStore.getAllKeys());
  for (const k of allBlobKeys) {
    if (!protectedBlobs.has(k)) blobStore.delete(k);
  }
  await txDone(tx);
}

export async function clearAllData() {
  const db = await openDB();
  const tx = db.transaction(['messages', 'attachments', 'media_blobs', 'threads', 'contacts'], 'readwrite');
  for (const name of ['messages', 'attachments', 'media_blobs', 'threads', 'contacts']) {
    tx.objectStore(name).clear();
  }
  await txDone(tx);
}

// --- Full Vault Backup (.zip with media OR lightweight .json) & Smart-Merge Restore ---

export async function exportVaultBackup({ includeMedia = true } = {}) {
  const db = await openDB();
  const tx = db.transaction(['messages', 'attachments', 'threads', 'contacts', 'settings'], 'readonly');
  const [messages, attachments, threads, contacts, settingsRow] = await Promise.all([
    reqToPromise(tx.objectStore('messages').getAll()),
    reqToPromise(tx.objectStore('attachments').getAll()),
    reqToPromise(tx.objectStore('threads').getAll()),
    reqToPromise(tx.objectStore('contacts').getAll()),
    reqToPromise(tx.objectStore('settings').get('app')),
  ]);
  await txDone(tx);

  const manifest = {
    app: 'Metakit+',
    formatVersion: 2,
    exportedAt: new Date().toISOString(),
    includeMedia: Boolean(includeMedia),
    settings: settingsRow?.value || DEFAULT_SETTINGS,
    threads,
    contacts,
    messages,
    attachments,
    blobManifest: [],
  };

  if (!includeMedia) {
    const jsonStr = JSON.stringify(manifest, null, 2);
    return {
      blob: new Blob([jsonStr], { type: 'application/json' }),
      ext: 'json',
      counts: { messages: messages.length, attachments: attachments.length, blobs: 0 },
    };
  }

  // Read all media blobs in a separate tx and pack into a single ZIP
  const btx = db.transaction('media_blobs', 'readonly');
  const blobs = await reqToPromise(btx.objectStore('media_blobs').getAll());
  await txDone(btx);

  const zipEntries = [];
  let idx = 0;
  for (const rec of blobs) {
    if (!rec?.blobKey || !rec.blob) continue;
    const ext = extFromMime(rec.mimeType || rec.blob.type) || 'bin';
    const safePath = `blobs/${String(++idx).padStart(5, '0')}.${ext}`;
    const bytes = new Uint8Array(await rec.blob.arrayBuffer());
    zipEntries.push({ name: safePath, data: bytes });
    manifest.blobManifest.push({
      blobKey: rec.blobKey,
      path: safePath,
      mimeType: rec.mimeType || rec.blob.type || 'application/octet-stream',
      filename: rec.filename || '',
      isPreview: Boolean(rec.isPreview),
    });
  }

  const enc = new TextEncoder();
  zipEntries.unshift({ name: 'vault.json', data: enc.encode(JSON.stringify(manifest)) });

  return {
    blob: buildZipBlob(zipEntries),
    ext: 'zip',
    counts: { messages: messages.length, attachments: attachments.length, blobs: manifest.blobManifest.length },
  };
}

export async function importVaultBackup(file) {
  if (!file) throw new Error('Chưa chọn tệp sao lưu');
  const buf = await file.arrayBuffer();
  const u8 = new Uint8Array(buf);
  const isZip = u8.length >= 4 && u8[0] === 0x50 && u8[1] === 0x4b && u8[2] === 0x03 && u8[3] === 0x04;

  let manifest = null;
  const blobFiles = new Map();

  if (isZip) {
    const entries = await parseZipEntries(u8);
    const dec = new TextDecoder();
    for (const e of entries) {
      if (e.name === 'vault.json' || e.name.endsWith('/vault.json')) {
        manifest = JSON.parse(dec.decode(e.data));
      } else {
        blobFiles.set(e.name, e.data);
      }
    }
  } else {
    manifest = JSON.parse(new TextDecoder().decode(u8));
  }

  if (!manifest || !Array.isArray(manifest.messages)) {
    throw new Error('Định dạng tệp sao lưu Metakit+ không hợp lệ');
  }

  // Smart conflict-free merge using upsertBatch (preserves existing unsent messages & edit histories)
  const CHUNK = 400;
  const msgs = manifest.messages || [];
  const atts = manifest.attachments || [];
  const threads = manifest.threads || [];
  const contacts = manifest.contacts || [];

  await upsertBatch({ threads, contacts });
  for (let i = 0; i < msgs.length; i += CHUNK) {
    await upsertBatch({ messages: msgs.slice(i, i + CHUNK) });
  }
  for (let i = 0; i < atts.length; i += CHUNK) {
    await upsertBatch({ attachments: atts.slice(i, i + CHUNK) });
  }

  let blobsRestored = 0;
  if (Array.isArray(manifest.blobManifest) && blobFiles.size > 0) {
    for (const item of manifest.blobManifest) {
      if (!item?.blobKey || !item.path) continue;
      const bytes = blobFiles.get(item.path);
      if (!bytes) continue;
      if (await hasMediaBlob(item.blobKey)) continue;
      await saveMediaBlob({
        blobKey: item.blobKey,
        blob: new Blob([bytes], { type: item.mimeType || 'application/octet-stream' }),
        mimeType: item.mimeType || 'application/octet-stream',
        filename: item.filename || '',
        isPreview: Boolean(item.isPreview),
      });
      blobsRestored++;
    }
  }

  return {
    messages: msgs.length,
    attachments: atts.length,
    threads: threads.length,
    blobs: blobsRestored,
  };
}
