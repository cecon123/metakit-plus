(() => {
  'use strict';

  if (window.__FB_UNSENT_SAVER_INJECTED__) return;
  window.__FB_UNSENT_SAVER_INJECTED__ = true;

  const MSG_SRC_MAIN = '__FB_UNSENT_SAVER_MAIN__';
  const MSG_SRC_ISO = '__FB_UNSENT_SAVER_ISO__';
  const CURRENT_PLATFORM = location.hostname.includes('instagram.com') ? 'instagram' : 'facebook';

  // Live settings synced from content.js (privacy flags mirrored in localStorage for 0ms document_start blocking)
  const PRIVACY_CACHE_KEY = '__metakit_privacy_flags__';
  const settings = {
    enabled: true,
    showMediaDownloadButtons: true,
    autoFetchEnabled: true,
    autoFetchPages: 3,
    maxFileSizeMB: 50,
    saveImages: true,
    saveGifs: true,
    saveStickers: true,
    saveVideos: true,
    saveAudio: true,
    saveFiles: true,
    blockSeen: false,
    blockTyping: false,
    anonymousStory: false,
  };
  try {
    const cachedPriv = JSON.parse(localStorage.getItem(PRIVACY_CACHE_KEY) || 'null');
    if (cachedPriv && typeof cachedPriv === 'object') {
      settings.blockSeen = Boolean(cachedPriv.blockSeen);
      settings.blockTyping = Boolean(cachedPriv.blockTyping);
      settings.anonymousStory = Boolean(cachedPriv.anonymousStory);
    }
  } catch {}

  function persistPrivacyMirror() {
    try {
      localStorage.setItem(
        PRIVACY_CACHE_KEY,
        JSON.stringify({
          blockSeen: Boolean(settings.blockSeen),
          blockTyping: Boolean(settings.blockTyping),
          anonymousStory: Boolean(settings.anonymousStory),
        })
      );
    } catch {}
  }

  // --- 0. Privacy Network & E2EE Worker Interceptors (Block Seen / Block Typing / Anonymous Story) ---
  // Runs at document_start with ZERO extra permissions; passes through 100% untouched when all 3 flags are false.
  const SEEN_HTTP_RE = /change_read_status|mark_thread_as_read|MercuryMarkRead|LSSetThreadRead|PolarisDirectMarkAsSeen|DirectMarkAsSeen|useIGDMarkThreadAsReadMutation|useIGDMarkThreadAsReadValidationMutation|MarkThreadAsRead|direct_v2\/threads\/[^/]+\/items\/[^/]+\/seen|MarkThreadRead|MarkReadMutation|mark_as_seen|mark_visual_item_seen/i;
  const TYPING_HTTP_RE = /\/ajax\/messaging\/typ\.php|send_typing|DirectTypingIndicator|LSIndicateActivity|TypingIndicatorMutation|indicate_activity|sendChatState/i;
  const STORY_SEEN_HTTP_RE = /storiesUpdateSeenState|StoriesUpdateSeenState|storiesUpdateStorySeenReceiptsLastSeenTime|PolarisStoriesV3SeenMutation|StoriesV3Seen|stories\/reel\/seen|story_seen|view_seen_at|useStoriesUpdateSeenStateMutation/i;

  const privacyStats = { httpBlocked: 0, wsBlocked: 0, mawBlocked: 0, portBlocked: 0 };
  try { window.__metakitPrivacyStats = privacyStats; } catch {}

  function shouldBlockHttpRequest(urlStr, bodyStr) {
    if (!settings.blockSeen && !settings.blockTyping && !settings.anonymousStory) return false;
    const hay = `${urlStr || ''}\n${bodyStr || ''}`;
    if (settings.blockSeen && SEEN_HTTP_RE.test(hay)) return true;
    if (settings.blockTyping && TYPING_HTTP_RE.test(hay)) return true;
    if (settings.anonymousStory && STORY_SEEN_HTTP_RE.test(hay)) return true;
    return false;
  }

  function isBlockedMawRpc(name, arg) {
    if (!settings.blockSeen && !settings.blockTyping) return false;
    const n = String(name || '');
    const subType = arg && typeof arg === 'object' ? String(arg.type || '') : '';
    const target = subType ? `${n}:${subType}` : n;
    if (settings.blockTyping && /sendChatStateFromComposer|sendChatState|sendTyping|TypingState|indicateActivity/i.test(target)) {
      return true;
    }
    if (settings.blockSeen && /wmiMessengerMarkThreadRead|markThreadRead|markThreadAsRead|sendReadReceipt|sendReceipt|markAsRead|markRead/i.test(target)) {
      return true;
    }
    return false;
  }

  function bodyToCheckString(body) {
    if (!body) return '';
    if (typeof body === 'string') return body.slice(0, 4000);
    if (body instanceof URLSearchParams) return body.toString().slice(0, 4000);
    if (typeof FormData !== 'undefined' && body instanceof FormData) {
      const parts = [];
      try {
        for (const [k, v] of body.entries()) {
          if (typeof v === 'string') parts.push(`${k}=${v.slice(0, 500)}`);
          if (parts.length >= 20) break;
        }
      } catch {}
      return parts.join('&');
    }
    return '';
  }

  // Hook window.fetch
  const origFetch = window.fetch;
  if (typeof origFetch === 'function') {
    window.fetch = function (input, init) {
      try {
        if (settings.blockSeen || settings.blockTyping || settings.anonymousStory) {
          const url = typeof input === 'string' ? input : (input && typeof input.url === 'string' ? input.url : '');
          const bodyStr = bodyToCheckString(init?.body);
          if (shouldBlockHttpRequest(url, bodyStr)) {
            privacyStats.httpBlocked++;
            return Promise.resolve(
              new Response(JSON.stringify({ data: {}, status: 'ok' }), {
                status: 200,
                headers: { 'Content-Type': 'application/json' },
              })
            );
          }
        }
      } catch {}
      return origFetch.apply(this, arguments);
    };
  }

  // Hook XMLHttpRequest
  const origXhrOpen = XMLHttpRequest.prototype.open;
  const origXhrSend = XMLHttpRequest.prototype.send;
  XMLHttpRequest.prototype.open = function (method, url) {
    this.__mkUrl = typeof url === 'string' ? url : String(url || '');
    return origXhrOpen.apply(this, arguments);
  };
  XMLHttpRequest.prototype.send = function (body) {
    try {
      if ((settings.blockSeen || settings.blockTyping || settings.anonymousStory) && shouldBlockHttpRequest(this.__mkUrl || '', bodyToCheckString(body))) {
        privacyStats.httpBlocked++;
        Object.defineProperty(this, 'readyState', { value: 4, configurable: true });
        Object.defineProperty(this, 'status', { value: 200, configurable: true });
        Object.defineProperty(this, 'responseText', { value: '{"data":{},"status":"ok"}', configurable: true });
        Object.defineProperty(this, 'response', { value: '{"data":{},"status":"ok"}', configurable: true });
        setTimeout(() => {
          try { this.onreadystatechange?.(); } catch {}
          try { this.onload?.(); } catch {}
        }, 0);
        return;
      }
    } catch {}
    return origXhrSend.apply(this, arguments);
  };

  // Hook navigator.sendBeacon
  if (navigator && typeof navigator.sendBeacon === 'function') {
    const origBeacon = navigator.sendBeacon.bind(navigator);
    navigator.sendBeacon = function (url, data) {
      try {
        if ((settings.blockSeen || settings.blockTyping || settings.anonymousStory) && shouldBlockHttpRequest(String(url || ''), bodyToCheckString(data))) {
          privacyStats.httpBlocked++;
          return true;
        }
      } catch {}
      return origBeacon(url, data);
    };
  }

  // Hook WebSocket.prototype.send for Messenger Cloud & IG Direct MQTT read-receipt / typing frames
  const wsDecoder = new TextDecoder('utf-8', { fatal: false });
  const origWsSend = WebSocket.prototype.send;
  const WS_SEEN_RE = /"label"\s*:\s*"21"|last_read_watermark_ts|"action"\s*:\s*"mark_seen"|"action"\s*:\s*"mark_visual_item_seen"|mark_thread_read|mark_read|thread_mark_read|read_receipt|"mark_as_seen"|\/mark_thread/i;
  const WS_TYPING_RE = /"action"\s*:\s*"indicate_activity"|indicate_activity|"is_typing"|"queue_name"\s*:\s*"typing_|"label"\s*:\s*"49"|\/typing|"typing_state"|send_typing/i;
  const WS_SEND_MSG_GUARD_RE = /"action"\s*:\s*"send_item"|"label"\s*:\s*"46"|"send_type"\s*:/i;
  WebSocket.prototype.send = function (data) {
    try {
      if (settings.blockSeen || settings.blockTyping) {
        let text = '';
        if (typeof data === 'string') {
          text = data;
        } else if (data instanceof ArrayBuffer) {
          if (data.byteLength <= 16384) text = wsDecoder.decode(new Uint8Array(data));
        } else if (ArrayBuffer.isView(data)) {
          if (data.byteLength <= 16384) text = wsDecoder.decode(new Uint8Array(data.buffer, data.byteOffset, data.byteLength));
        }
        if (text && !WS_SEND_MSG_GUARD_RE.test(text)) {
          // Only drop explicit read-receipt / typing MQTT publishes; NEVER drop real message sends!
          if (settings.blockSeen && WS_SEEN_RE.test(text)) {
            privacyStats.wsBlocked++;
            return;
          }
          if (settings.blockTyping && WS_TYPING_RE.test(text)) {
            privacyStats.wsBlocked++;
            return;
          }
        }
      }
    } catch {}
    return origWsSend.apply(this, arguments);
  };

  // Hook MessagePort.prototype.postMessage & Worker.prototype.postMessage for Messenger E2EE (MAWMainV4WebWorkerBundle)
  // Live-verified: E2EE typing ("sendChatStateFromComposer") & read receipts travel as JSON request batches over MessagePort!
  function filterWorkerBridgePayload(msg) {
    if (!msg || (!settings.blockSeen && !settings.blockTyping)) return { drop: false, msg };
    if (Array.isArray(msg)) {
      let removed = 0;
      const kept = [];
      for (const item of msg) {
        if (item && item.type === 'request' && item.content && isBlockedMawRpc(item.content.name, item.content.arg)) {
          removed++;
          continue;
        }
        kept.push(item);
      }
      if (removed > 0) {
        privacyStats.portBlocked += removed;
        return kept.length ? { drop: false, msg: kept } : { drop: true, msg: null };
      }
      return { drop: false, msg };
    }
    if (typeof msg === 'object' && msg.type === 'request' && msg.content && isBlockedMawRpc(msg.content.name, msg.content.arg)) {
      privacyStats.portBlocked++;
      return { drop: true, msg: null };
    }
    return { drop: false, msg };
  }

  if (typeof MessagePort !== 'undefined' && typeof MessagePort.prototype.postMessage === 'function') {
    const origPortPost = MessagePort.prototype.postMessage;
    MessagePort.prototype.postMessage = function (message, transfer) {
      try {
        if (settings.blockSeen || settings.blockTyping) {
          const res = filterWorkerBridgePayload(message);
          if (res.drop) return;
          if (res.msg !== message) {
            return transfer !== undefined ? origPortPost.call(this, res.msg, transfer) : origPortPost.call(this, res.msg);
          }
        }
      } catch {}
      return origPortPost.apply(this, arguments);
    };
  }

  if (typeof Worker !== 'undefined' && typeof Worker.prototype.postMessage === 'function') {
    const origWorkerPost = Worker.prototype.postMessage;
    Worker.prototype.postMessage = function (message, transfer) {
      try {
        if (settings.blockSeen || settings.blockTyping) {
          const res = filterWorkerBridgePayload(message);
          if (res.drop) return;
          if (res.msg !== message) {
            return transfer !== undefined ? origWorkerPost.call(this, res.msg, transfer) : origWorkerPost.call(this, res.msg);
          }
        }
      } catch {}
      return origWorkerPost.apply(this, arguments);
    };
  }

  // Direct MAWBridge hook (resolves fireAndForget / sendAndReceive cleanly with instant ack so MAWTimedBridge never warns)
  let mawBridgeHooked = false;
  function tryHookMawBridge() {
    if (mawBridgeHooked || CURRENT_PLATFORM !== 'facebook') return;
    try {
      if (typeof window.require !== 'function') return;
      const mawMod = window.require('MAWBridge');
      const bridge = mawMod?.getBridge?.();
      if (!bridge || typeof bridge.fireAndForget !== 'function') return;
      if (bridge.__metakitHooked) {
        mawBridgeHooked = true;
        return;
      }
      const origFaf = bridge.fireAndForget;
      bridge.fireAndForget = function (ns, name, arg, silent, callbacks, opts) {
        if (isBlockedMawRpc(name, arg)) {
          privacyStats.mawBlocked++;
          try { callbacks?.onAck?.({ ok: true }); } catch {}
          return Promise.resolve();
        }
        return origFaf.apply(this, arguments);
      };
      if (typeof bridge.sendAndReceive === 'function') {
        const origSar = bridge.sendAndReceive;
        bridge.sendAndReceive = function (ns, name, arg, silent, callbacks, opts) {
          if (isBlockedMawRpc(name, arg)) {
            privacyStats.mawBlocked++;
            try { callbacks?.onAck?.({ ok: true }); } catch {}
            return Promise.resolve(undefined);
          }
          return origSar.apply(this, arguments);
        };
      }
      bridge.__metakitHooked = true;
      mawBridgeHooked = true;
    } catch {}
  }

  // --- 1. Bounded URL.createObjectURL hook for E2EE decrypted media blobs ---
  const MAX_BLOB_CACHE = 300;
  const BLOB_TTL_MS = 180_000;
  const blobCache = new Map(); // blobUrl -> { blob, ts }

  const origCreateObjectURL = URL.createObjectURL.bind(URL);
  URL.createObjectURL = function (obj) {
    const url = origCreateObjectURL(obj);
    try {
      if (obj instanceof Blob && obj.size > 0) {
        const now = Date.now();
        blobCache.set(url, { blob: obj, ts: now });
        if (blobCache.size > MAX_BLOB_CACHE) {
          for (const [k, v] of blobCache) {
            if (now - v.ts > BLOB_TTL_MS || blobCache.size > MAX_BLOB_CACHE) {
              blobCache.delete(k);
            } else {
              break;
            }
          }
        }
      }
    } catch {}
    return url;
  };

  // --- 2. Pure BigInt I64 decoder (100% parity with FB I64.to_string) ---
  function i64ToString(v) {
    if (v == null) return '';
    if (typeof v === 'string') return v;
    if (typeof v === 'number' || typeof v === 'bigint') return String(v);
    if (Array.isArray(v) && v.length === 2 && typeof v[0] === 'number' && typeof v[1] === 'number') {
      const hi = BigInt(v[0]);
      const lo = BigInt(v[1] >>> 0);
      return ((hi << 32n) | lo).toString();
    }
    return '';
  }

  function i64ToNumber(v) {
    if (v == null) return 0;
    if (typeof v === 'number') return v;
    const s = i64ToString(v);
    const n = Number(s);
    return Number.isFinite(n) ? n : 0;
  }

  // --- 3. Facebook Text Unvaulter (MWUnvaultedText) ---
  let cachedUnvaultMod = null;
  function isVaulted(str) {
    return typeof str === 'string' && /^\d{6,}##\d{6,}/.test(str);
  }

  function unvaultText(str, isSecure = false) {
    if (typeof str !== 'string' || !str) return str ?? null;
    if (!isVaulted(str)) return str;
    try {
      if (!cachedUnvaultMod && typeof window.require === 'function') {
        cachedUnvaultMod = window.require('MWUnvaultedText');
      }
      const fn = cachedUnvaultMod?.getMWUnvaultedText;
      if (typeof fn === 'function') {
        let decoded = fn(Boolean(isSecure), str);
        if (typeof decoded === 'string' && !isVaulted(decoded)) return decoded;
        // Fallback: try opposite isSecure flag
        decoded = fn(!isSecure, str);
        if (typeof decoded === 'string' && !isVaulted(decoded)) return decoded;
      }
    } catch {}
    return str;
  }

  function classifyAttachment(typeNum, mimeType, filename) {
    const t = Number(typeNum);
    const mime = (mimeType || '').toLowerCase();
    const fname = (filename || '').toLowerCase();
    if (t === 1 || t === 10 || t === 14 || t === 15) return 'sticker';
    if (t === 3 || mime === 'image/gif' || fname.endsWith('.gif')) return 'gif';
    if (t === 2 || t === 8) return 'image';
    if (t === 4 || t === 9) return 'video';
    if (t === 5 || t === 12) return 'audio';
    if (t === 6) return 'file';
    if (t === 7) return 'xma';
    if (mime.startsWith('video/')) return 'video';
    if (mime.startsWith('audio/')) return 'audio';
    if (mime.startsWith('image/')) return 'image';
    return 'other';
  }

  // --- 4. Batched bridge emitter (MAIN -> ISOLATED) ---
  let selfUserId = '';
  const pending = {
    messages: new Map(),
    orderedMessages: [], // ordered transitions (e.g. prev + unsent)
    attachments: new Map(),
    threads: new Map(),
    contacts: new Map(),
    stickers: new Map(),
  };
  let flushTimer = null;

  function scheduleFlush() {
    if (flushTimer) return;
    const count =
      pending.messages.size +
      pending.orderedMessages.length +
      pending.attachments.size +
      pending.threads.size +
      pending.contacts.size +
      pending.stickers.size;
    if (count >= 45) {
      flushPending();
      return;
    }
    flushTimer = setTimeout(flushPending, 140);
  }

  function flushPending() {
    if (flushTimer) {
      clearTimeout(flushTimer);
      flushTimer = null;
    }
    const msgs = [...pending.messages.values(), ...pending.orderedMessages];
    const atts = [...pending.attachments.values()];
    const threads = [...pending.threads.values()];
    const contacts = [...pending.contacts.values()];
    const stickers = [...pending.stickers.values()];

    pending.messages.clear();
    pending.orderedMessages.length = 0;
    pending.attachments.clear();
    pending.threads.clear();
    pending.contacts.clear();
    pending.stickers.clear();

    if (!msgs.length && !atts.length && !threads.length && !contacts.length && !stickers.length) {
      return;
    }

    try {
      window.postMessage(
        {
          source: MSG_SRC_MAIN,
          type: 'BATCH',
          payload: { messages: msgs, attachments: atts, threads, contacts, stickers },
        },
        '*'
      );
    } catch {}
  }

  // --- 5. Row serializers (with automatic MWUnvaultedText decoding!) ---
  let lsDb = null;

  function serializeMessage(v) {
    if (!v || !v.messageId) return null;
    const messageId = String(v.messageId);
    const threadKey = i64ToString(v.threadKey);
    const senderId = i64ToString(v.senderId);
    const stickerId = i64ToString(v.stickerId);
    const timestampMs = i64ToNumber(v.timestampMs);
    const unsentTimestampMs = i64ToNumber(v.unsentTimestampMs);
    const transportKey = typeof v.transportKey === 'string' ? v.transportKey : '';
    const isSecure = transportKey === 'WhatsApp';

    const rawText = typeof v.text === 'string' ? v.text : null;
    const text = rawText != null ? unvaultText(rawText, isSecure) : null;
    const replySnippet = typeof v.replySnippet === 'string' ? unvaultText(v.replySnippet, isSecure) : null;
    const replyMessageText = typeof v.replyMessageText === 'string' ? unvaultText(v.replyMessageText, isSecure) : null;

    return {
      messageId,
      offlineThreadingId: v.offlineThreadingId ? String(v.offlineThreadingId) : '',
      platform: CURRENT_PLATFORM,
      threadKey,
      senderId,
      timestampMs,
      text,
      stickerId: stickerId && stickerId !== '0' ? stickerId : null,
      isAdminMessage: Boolean(v.isAdminMessage),
      isOutgoing: Boolean(selfUserId && senderId === selfUserId),
      transportKey,
      replySourceId: v.replySourceId ? String(v.replySourceId) : null,
      replySnippet,
      replyMessageText,
      editCount: i64ToNumber(v.editCount),
      isUnsent: Boolean(v.isUnsent),
      unsentTimestampMs,
    };
  }

  function serializeAttachment(v) {
    if (!v || !v.messageId || !v.attachmentFbid) return null;
    const transportKey = typeof v.transportKey === 'string' ? v.transportKey : '';
    const isSecure = transportKey === 'WhatsApp';
    const attachmentType = i64ToNumber(v.attachmentType);
    const mimeType =
      v.playableUrlMimeType ||
      v.attachmentMimeType ||
      v.previewUrlMimeType ||
      v.imageUrlMimeType ||
      '';
    const filename = typeof v.filename === 'string' ? unvaultText(v.filename, isSecure) : '';
    const category = classifyAttachment(attachmentType, mimeType, filename);

    const playableUrl = typeof v.playableUrl === 'string' ? v.playableUrl : '';
    const playableUrlFallback = typeof v.playableUrlFallback === 'string' ? v.playableUrlFallback : '';
    const previewUrl =
      (typeof v.previewUrlLarge === 'string' && v.previewUrlLarge) ||
      (typeof v.previewUrl === 'string' && v.previewUrl) ||
      '';
    const previewUrlFallback = typeof v.previewUrlFallback === 'string' ? v.previewUrlFallback : '';
    const imageUrl = typeof v.imageUrl === 'string' ? v.imageUrl : '';

    const titleText = typeof v.titleText === 'string' ? unvaultText(v.titleText, isSecure) : '';
    const subtitleText = typeof v.subtitleText === 'string' ? unvaultText(v.subtitleText, isSecure) : '';
    const descriptionText = typeof v.descriptionText === 'string' ? unvaultText(v.descriptionText, isSecure) : '';
    const actionUrl = typeof v.actionUrl === 'string' ? v.actionUrl : '';

    // Skip Facebook's empty tombstone XMA placeholder (type 7, desc="Bạn đã xóa một tin nhắn", no url/title/media)
    if (
      attachmentType === 7 &&
      !titleText &&
      !subtitleText &&
      !actionUrl &&
      !playableUrl &&
      !previewUrl &&
      !imageUrl
    ) {
      return null;
    }

    return {
      messageId: String(v.messageId),
      threadKey: i64ToString(v.threadKey),
      attachmentFbid: String(v.attachmentFbid),
      attachmentType,
      category,
      filename,
      filesize: i64ToNumber(v.filesize),
      mimeType,
      playableUrl,
      playableUrlFallback,
      previewUrl,
      previewUrlFallback,
      imageUrl,
      dashManifest: typeof v.dashManifest === 'string' ? v.dashManifest : '',
      playableDurationMs: i64ToNumber(v.playableDurationMs),
      previewWidth: i64ToNumber(v.previewWidthLarge || v.previewWidth),
      previewHeight: i64ToNumber(v.previewHeightLarge || v.previewHeight),
      titleText,
      subtitleText,
      descriptionText,
      actionUrl,
      transportKey,
    };
  }

  function serializeAttachmentItem(v) {
    if (!v || !v.messageId || !v.attachmentFbid) return null;
    const idx = i64ToNumber(v.attachmentIndex);
    const fbid = `${v.attachmentFbid}_item_${idx}`;
    const mimeType = v.playableUrlMimeType || v.previewUrlMimeType || '';
    const category = v.playableUrl ? classifyAttachment(0, mimeType, '') : 'xma';
    return {
      messageId: String(v.messageId),
      threadKey: i64ToString(v.threadKey),
      attachmentFbid: fbid,
      attachmentType: 7,
      category,
      filename: '',
      filesize: 0,
      mimeType,
      playableUrl: typeof v.playableUrl === 'string' ? v.playableUrl : '',
      playableUrlFallback: typeof v.playableUrlFallback === 'string' ? v.playableUrlFallback : '',
      previewUrl:
        (typeof v.previewUrlLarge === 'string' && v.previewUrlLarge) ||
        (typeof v.previewUrl === 'string' && v.previewUrl) ||
        '',
      previewUrlFallback: typeof v.previewUrlFallback === 'string' ? v.previewUrlFallback : '',
      imageUrl: typeof v.imageUrl === 'string' ? v.imageUrl : '',
      dashManifest: typeof v.dashManifest === 'string' ? v.dashManifest : '',
      playableDurationMs: 0,
      previewWidth: i64ToNumber(v.previewWidth),
      previewHeight: i64ToNumber(v.previewHeight),
      titleText: typeof v.titleText === 'string' ? unvaultText(v.titleText, false) : '',
      subtitleText: typeof v.subtitleText === 'string' ? unvaultText(v.subtitleText, false) : '',
      descriptionText: typeof v.bodyText === 'string' ? unvaultText(v.bodyText, false) : '',
      actionUrl: '',
      transportKey: '',
    };
  }

  function pickHttpUrl(...urls) {
    for (const u of urls) {
      if (typeof u === 'string' && /^https?:\/\//i.test(u.trim())) return u.trim();
    }
    return '';
  }

  function serializeThread(v) {
    if (!v || v.threadKey == null) return null;
    const threadKey = i64ToString(v.threadKey);
    if (!threadKey) return null;
    return {
      threadKey,
      platform: CURRENT_PLATFORM,
      name: typeof v.threadName === 'string' ? unvaultText(v.threadName, false) : '',
      avatarUrl: pickHttpUrl(v.threadPictureUrl, v.threadPictureUrlFallback),
      threadType: i64ToNumber(v.threadType),
      lastActivityMs: i64ToNumber(v.lastActivityTimestampMs),
    };
  }

  function recordParticipantRow(v) {
    if (!v || v.threadKey == null || v.contactId == null) return;
    const threadKey = i64ToString(v.threadKey);
    const contactId = i64ToString(v.contactId);
    if (!threadKey || !contactId || (selfUserId && contactId === selfUserId)) return;
    const cur = pending.threads.get(threadKey) || { threadKey, platform: CURRENT_PLATFORM, participantIds: [] };
    if (!cur.participantIds) cur.participantIds = [];
    if (!cur.participantIds.includes(contactId)) cur.participantIds.push(contactId);
    pending.threads.set(threadKey, cur);
  }

  function serializeContact(v) {
    if (!v || v.id == null) return null;
    const id = i64ToString(v.id);
    if (!id) return null;
    return {
      id,
      name: typeof v.name === 'string' ? unvaultText(v.name, false) : '',
      firstName: typeof v.firstName === 'string' ? unvaultText(v.firstName, false) : '',
      avatarUrl: pickHttpUrl(v.profilePictureLargeUrl, v.profilePictureUrl, v.profilePictureFallbackUrl),
    };
  }

  // Sticker URL lookup cache
  const stickerUrlsMap = new Map();
  const pendingStickerMsgLinks = new Map();

  function extractStickerUrls(v) {
    if (!v) return [];
    const urls = [];
    for (const k of ['imageUrl', 'previewUrl', 'spriteUrl', 'animationUrl', 'playableUrl', 'url']) {
      if (typeof v[k] === 'string' && /^https?:\/\//i.test(v[k]) && !urls.includes(v[k])) {
        urls.push(v[k]);
      }
    }
    return urls;
  }

  function recordStickerRow(v) {
    if (!v || v.stickerId == null) return;
    const sid = i64ToString(v.stickerId);
    const urls = extractStickerUrls(v);
    if (!sid || !urls.length) return;
    stickerUrlsMap.set(sid, urls);
    const waiting = pendingStickerMsgLinks.get(sid);
    if (waiting) {
      for (const messageId of waiting) {
        pending.stickers.set(`${messageId}::${sid}`, { messageId, stickerId: sid, urls });
      }
      pendingStickerMsgLinks.delete(sid);
      scheduleFlush();
    }
  }

  function linkMessageSticker(msgRec) {
    if (!msgRec || !msgRec.stickerId) return;
    const sid = msgRec.stickerId;
    const urls = stickerUrlsMap.get(sid);
    if (urls && urls.length) {
      pending.stickers.set(`${msgRec.messageId}::${sid}`, {
        messageId: msgRec.messageId,
        stickerId: sid,
        urls,
      });
    } else {
      let set = pendingStickerMsgLinks.get(sid);
      if (!set) {
        set = new Set();
        pendingStickerMsgLinks.set(sid, set);
      }
      set.add(msgRec.messageId);
      if (lsDb?.tables?.stickers?.get) {
        try {
          const i64 = window.require('I64');
          const key = i64?.of_string ? [i64.of_string(sid)] : null;
          if (key) {
            Promise.resolve(lsDb.tables.stickers.get(key))
              .then((row) => { if (row) recordStickerRow(row); })
              .catch(() => {});
          }
        } catch {}
      }
    }
  }

  // --- 6. E2EE Unsend Correlator (delete oldMid -> 2ms later add newMid with isUnsent: true!) ---
  const recentDeletedMsgs = []; // { rec, deletedAt }

  function recordDeletedMessage(rec) {
    if (!rec || rec.isUnsent) return;
    const now = Date.now();
    recentDeletedMsgs.push({ rec, deletedAt: now });
    // Prune entries older than 15 seconds
    while (recentDeletedMsgs.length > 80 || (recentDeletedMsgs.length && now - recentDeletedMsgs[0].deletedAt > 15_000)) {
      recentDeletedMsgs.shift();
    }
  }

  function popMatchingDeletedMessage(unsentRec) {
    const now = Date.now();
    let bestIdx = -1;
    let bestDelta = Infinity;
    for (let i = recentDeletedMsgs.length - 1; i >= 0; i--) {
      const { rec, deletedAt } = recentDeletedMsgs[i];
      if (now - deletedAt > 15_000) continue;
      if (rec.threadKey !== unsentRec.threadKey) continue;
      if (unsentRec.senderId && rec.senderId && rec.senderId !== unsentRec.senderId) continue;
      const delta = Math.abs((rec.timestampMs || 0) - (unsentRec.timestampMs || 0));
      if (delta <= 2500 && delta < bestDelta) {
        bestDelta = delta;
        bestIdx = i;
      }
    }
    if (bestIdx !== -1) {
      const [hit] = recentDeletedMsgs.splice(bestIdx, 1);
      return hit.rec;
    }
    return null;
  }

  // --- 7. Live ReStore Event Handlers ---
  function handleMessageEvent(_key, event) {
    if (!event) return;

    if (event.operation === 'delete' && event.prevValue) {
      const prev = serializeMessage(event.prevValue);
      if (prev && !prev.isUnsent) {
        recordDeletedMessage(prev);
        // Ensure original message is persisted before deletion even if optimistic->confirmed just happened
        if (prev.text || prev.stickerId) {
          pending.messages.set(prev.messageId, prev);
          linkMessageSticker(prev);
          scheduleFlush();
        }
      }
      return;
    }

    if (event.operation === 'add' && event.value) {
      const rec = serializeMessage(event.value);
      if (!rec) return;

      // E2EE unsend arrives as `add` with a BRAND NEW messageId + isUnsent: true + text: null!
      if (rec.isUnsent && !rec.text) {
        const deletedOrig = popMatchingDeletedMessage(rec);
        if (deletedOrig) {
          rec.originalMessageId = deletedOrig.messageId;
          rec.text = deletedOrig.text;
          rec.stickerId = rec.stickerId || deletedOrig.stickerId;
          pending.orderedMessages.push(deletedOrig, rec);
          linkMessageSticker(rec);
          scheduleFlush();
          scheduleFiberScan();
          return;
        }
      }

      pending.messages.set(rec.messageId, rec);
      linkMessageSticker(rec);
      scheduleFlush();
      if (rec.isUnsent) scheduleFiberScan();
      return;
    }

    if (event.operation === 'put' && event.value) {
      const next = serializeMessage(event.value);
      if (!next) return;
      const prev = event.prevValue ? serializeMessage(event.prevValue) : null;
      if (next.isUnsent && prev && !prev.isUnsent) {
        if (!next.text && prev.text) next.text = prev.text;
        if (!next.stickerId && prev.stickerId) next.stickerId = prev.stickerId;
        pending.orderedMessages.push(prev, next);
        linkMessageSticker(prev);
        scheduleFlush();
        scheduleFiberScan();
      } else {
        pending.messages.set(next.messageId, next);
        linkMessageSticker(next);
        scheduleFlush();
        if (next.isUnsent) scheduleFiberScan();
      }
    }
  }

  // Background E2EE media decryptor: automatically fetches & decrypts incoming E2EE attachments
  // via MAWBridge ("getBlobDataUrlByPlaintextHash" + MAWDownloadMediaInWorker) even when the user
  // is currently viewing another chat or Newsfeed! Does NOT mark any thread as read.
  const e2eeAutoFetched = new Set();
  const e2eeAutoQueue = [];
  let e2eeAutoActive = 0;

  async function processOneE2eeAutoFetch(rawVal, rec) {
    if (!settings.enabled || CURRENT_PLATFORM !== 'facebook' || typeof window.require !== 'function') return;
    const fbid = String(rec.attachmentFbid || '');
    if (!fbid || fbid === '0') return;

    try {
      const sarMod = window.require('MAWBridgeSendAndReceive');
      const hashMod = window.require('WAHashUtils');
      if (typeof sarMod?.sendAndReceive !== 'function' || typeof hashMod?.stringToPlaintextHash !== 'function') return;

      const plaintextHash = hashMod.stringToPlaintextHash(fbid);
      const tryGetBlob = async () => {
        try {
          const res = await sarMod.sendAndReceive('backend', 'getBlobDataUrlByPlaintextHash', {
            description: 'MAWForwardMessageFromSecureThread',
            plaintextHash,
          });
          if (res instanceof Blob && res.size > 0) return res;
          if (typeof res === 'string' && (res.startsWith('blob:') || res.startsWith('data:'))) {
            const r = await fetch(res);
            if (r.ok) {
              const b = await r.blob();
              if (b.size > 0) return b;
            }
          }
        } catch {}
        return null;
      };

      let blob = await tryGetBlob();
      if (!blob && rawVal) {
        // Trigger worker CDN download+decrypt for unopened E2EE thread, then poll twice
        try {
          const dlMod = window.require('MAWDownloadMediaInWorker');
          const dbMod = window.require('LSDatabaseSingleton');
          const dbPromise = dbMod?.getLSDatabaseSingletonPromiseOrValue?.() || Promise.resolve(lsDb);
          if (typeof dlMod?.downloadMediaInWorker === 'function' && dbPromise) {
            dlMod.downloadMediaInWorker({
              attachment: rawVal,
              dbPromise,
              triggerUIView: 'manual-retry-thread',
            });
          }
        } catch {}
        for (const delay of [1400, 3200]) {
          await new Promise((r) => setTimeout(r, delay));
          blob = await tryGetBlob();
          if (blob) break;
        }
      }

      if (blob && blob.size > 0) {
        window.postMessage(
          {
            source: MSG_SRC_MAIN,
            type: 'E2EE_BLOB',
            payload: {
              attachmentId: `${rec.messageId}::${fbid}`,
              blobKey: `att:${fbid}`,
              mimeType: blob.type || rec.mimeType || 'application/octet-stream',
              filename: rec.filename || '',
              size: blob.size,
              isPreview: false,
              blob,
            },
          },
          '*'
        );
      }
    } catch {}
  }

  function drainE2eeAutoQueue() {
    while (e2eeAutoActive < 2 && e2eeAutoQueue.length > 0) {
      const job = e2eeAutoQueue.shift();
      e2eeAutoActive++;
      processOneE2eeAutoFetch(job.rawVal, job.rec)
        .catch(() => {})
        .finally(() => {
          e2eeAutoActive--;
          drainE2eeAutoQueue();
        });
    }
  }

  function isE2eeCategoryEnabled(category) {
    switch (category) {
      case 'image': return settings.saveImages !== false;
      case 'gif': return settings.saveGifs !== false;
      case 'sticker': return settings.saveStickers !== false;
      case 'video': return settings.saveVideos !== false;
      case 'audio': return settings.saveAudio !== false;
      case 'file':
      default: return settings.saveFiles !== false;
    }
  }

  function maybeAutoFetchE2eeAttachment(rawVal, rec) {
    if (!settings.enabled || CURRENT_PLATFORM !== 'facebook') return;
    if (!rec || rec.transportKey !== 'WhatsApp' || rec.category === 'xma') return;
    if (!isE2eeCategoryEnabled(rec.category)) return;
    const fbid = String(rec.attachmentFbid || '');
    if (!fbid || fbid === '0' || /^\d+$/.test(fbid) || e2eeAutoFetched.has(fbid)) return;
    const maxBytes = Math.max(1, Number(settings.maxFileSizeMB) || 50) * 1024 * 1024;
    if (rec.filesize > maxBytes) return;
    e2eeAutoFetched.add(fbid);
    if (e2eeAutoFetched.size > 600) {
      const first = e2eeAutoFetched.values().next().value;
      if (first) e2eeAutoFetched.delete(first);
    }
    e2eeAutoQueue.push({ rawVal, rec });
    drainE2eeAutoQueue();
  }

  function handleAttachmentEvent(_key, event) {
    if (!event || (event.operation !== 'add' && event.operation !== 'put') || !event.value) return;
    const rec = serializeAttachment(event.value);
    if (!rec) return;
    pending.attachments.set(`${rec.messageId}::${rec.attachmentFbid}`, rec);
    scheduleFlush();
    maybeAutoFetchE2eeAttachment(event.value, rec);
  }

  function handleAttachmentItemEvent(_key, event) {
    if (!event || (event.operation !== 'add' && event.operation !== 'put') || !event.value) return;
    const rec = serializeAttachmentItem(event.value);
    if (!rec) return;
    pending.attachments.set(`${rec.messageId}::${rec.attachmentFbid}`, rec);
    scheduleFlush();
  }

  function handleStickerEvent(_key, event) {
    if (!event || (event.operation !== 'add' && event.operation !== 'put') || !event.value) return;
    recordStickerRow(event.value);
  }

  function handleThreadEvent(_key, event) {
    if (!event || (event.operation !== 'add' && event.operation !== 'put') || !event.value) return;
    const rec = serializeThread(event.value);
    if (!rec) return;
    pending.threads.set(rec.threadKey, rec);
    scheduleFlush();
  }

  function handleContactEvent(_key, event) {
    if (!event || (event.operation !== 'add' && event.operation !== 'put') || !event.value) return;
    const rec = serializeContact(event.value);
    if (!rec) return;
    pending.contacts.set(rec.id, rec);
    scheduleFlush();
  }

  // Idle-chunked ReStore table scan (8ms time slices -> 60fps UI)
  async function scanTableIdle(table, maxRows, onRow) {
    if (!table || typeof table.entries !== 'function') return;
    const iter = table.entries();
    let count = 0;
    while (count < maxRows) {
      const start = performance.now();
      while (count < maxRows && performance.now() - start < 8) {
        const res = await iter.next();
        if (res.done) return;
        count++;
        if (res.value && res.value[1]) {
          try { onRow(res.value[1]); } catch {}
        }
      }
      await new Promise((r) => setTimeout(r, 16));
    }
  }

  let isScanningReStore = false;
  async function scanAllReStoreTables() {
    if (!lsDb || isScanningReStore) return;
    isScanningReStore = true;
    try {
      await scanTableIdle(lsDb.tables.threads, 500, (v) => {
        const r = serializeThread(v);
        if (r) pending.threads.set(r.threadKey, r);
      });
      await scanTableIdle(lsDb.tables.participants, 2000, (v) => recordParticipantRow(v));
      await scanTableIdle(lsDb.tables.contacts, 1500, (v) => {
        const r = serializeContact(v);
        if (r) pending.contacts.set(r.id, r);
      });
      await scanTableIdle(lsDb.tables.stickers, 500, (v) => recordStickerRow(v));
      await scanTableIdle(lsDb.tables.messages, 5000, (v) => {
        const r = serializeMessage(v);
        if (r) {
          pending.messages.set(r.messageId, r);
          linkMessageSticker(r);
        }
      });
      await scanTableIdle(lsDb.tables.attachments, 5000, (v) => {
        const r = serializeAttachment(v);
        if (r) pending.attachments.set(`${r.messageId}::${r.attachmentFbid}`, r);
      });
      await scanTableIdle(lsDb.tables.attachment_items, 1000, (v) => {
        const r = serializeAttachmentItem(v);
        if (r) pending.attachments.set(`${r.messageId}::${r.attachmentFbid}`, r);
      });
      flushPending();
    } finally {
      isScanningReStore = false;
    }
  }

  async function attachReStore(db) {
    lsDb = db;
    try {
      const cu = window.require('CurrentUser');
      const id = cu?.getID?.();
      const nonFb = cu?.getEIMU?.() || cu?.getPossiblyNonFacebookUserID?.();
      selfUserId = String((id && id !== '0') ? id : (nonFb && nonFb !== '0' ? nonFb : ''));
    } catch {}

    try { db.tables.messages?.subscribe(handleMessageEvent, undefined, undefined); } catch {}
    try { db.tables.attachments?.subscribe(handleAttachmentEvent, undefined, undefined); } catch {}
    try { db.tables.attachment_items?.subscribe(handleAttachmentItemEvent, undefined, undefined); } catch {}
    try { db.tables.stickers?.subscribe(handleStickerEvent, undefined, undefined); } catch {}
    try { db.tables.threads?.subscribe(handleThreadEvent, undefined, undefined); } catch {}
    try {
      db.tables.participants?.subscribe((_k, ev) => {
        if (ev && (ev.operation === 'add' || ev.operation === 'put') && ev.value) {
          recordParticipantRow(ev.value);
          scheduleFlush();
        }
      }, undefined, undefined);
    } catch {}
    try { db.tables.contacts?.subscribe(handleContactEvent, undefined, undefined); } catch {}

    await scanAllReStoreTables();
    tryHookMawBridge();
    scheduleFiberScan();
  }

  let initAttempts = 0;
  function tryConnectReStore() {
    initAttempts++;
    tryHookMawBridge();
    try {
      if (typeof window.require === 'function') {
        const mod = window.require('LSDatabaseSingleton');
        if (mod && mod.LSDatabaseSingleton) {
          Promise.resolve(mod.LSDatabaseSingleton)
            .then((db) => {
              if (db && db.tables && db.tables.messages) {
                attachReStore(db);
              } else if (initAttempts < 25) {
                setTimeout(tryConnectReStore, Math.min(4000, 400 * initAttempts));
              }
            })
            .catch(() => {
              if (initAttempts < 25) {
                setTimeout(tryConnectReStore, Math.min(4000, 400 * initAttempts));
              }
            });
          return;
        }
      }
    } catch {}
    if (initAttempts < 30) {
      setTimeout(tryConnectReStore, Math.min(4000, 300 * initAttempts));
    }
  }

  // --- 7b. Instagram Direct ("OffMsys" Slide / Relay Store) Capture ---
  // Live-verified on instagram.com/direct/t/...: IG Web stores Direct threads,
  // users, messages, attachments & unsend tombstones in RelayEnvironment Store.
  let igRelayStore = null;
  let igRelayAttempts = 0;
  let igScanTimer = null;
  const igThreadFbidToKey = new Map();
  const igKnownMsgs = new Map(); // messageId -> { threadKey, senderId, timestampMs }

  function findRelayEnvironment() {
    const mount = document.querySelector('[id^="mount_0_0"]');
    if (!mount) return null;
    const rk = Object.keys(mount).find((k) => k.startsWith('__reactContainer$'));
    if (!rk) return null;
    const q = [mount[rk]];
    let n = 0;
    while (q.length && n < 20000) {
      const f = q.shift();
      n++;
      const p = f.memoizedProps;
      const cand = p?.environment || p?.value?.environment;
      if (cand && typeof cand.getStore === 'function') return cand;
      if (f.child) q.push(f.child);
      if (f.sibling) q.push(f.sibling);
    }
    return null;
  }

  function scanInstagramRelayStore() {
    if (!igRelayStore) return;
    try {
      const src = igRelayStore.getSource?.();
      const ids = src?.getRecordIDs?.();
      if (!ids || !ids.length) return;
      const getRef = (ref) => (ref && ref.__ref ? src.get(ref.__ref) : null);

      // Ensure selfUserId is resolved on Instagram
      if (!selfUserId) {
        try {
          const cu = window.require('CurrentUser');
          const id = cu?.getEIMU?.() || cu?.getPossiblyNonFacebookUserID?.() || cu?.getID?.();
          if (id && id !== '0') selfUserId = String(id);
        } catch {}
      }

      // Pass 1: Users & Contacts (SlideUser + XDTUserDict)
      for (const id of ids) {
        const rec = src.get(id);
        if (!rec) continue;
        if (rec.__typename === 'SlideUser' && rec.id) {
          const ud = getRef(rec.user_dict);
          const cid = String(rec.id);
          const name = rec.name || ud?.full_name || ud?.username || '';
          const pic = ud?.profile_pic_url || '';
          if (name || pic) {
            pending.contacts.set(cid, {
              id: cid,
              name,
              username: ud?.username || '',
              avatarUrl: pic,
              updatedAt: Date.now(),
            });
          }
        }
      }

      // Pass 2: Threads (XFBIGDirectViewerThread)
      for (const id of ids) {
        const rec = src.get(id);
        if (!rec || rec.__typename !== 'XFBIGDirectViewerThread') continue;
        const fbid = String(rec.thread_fbid || rec.id || '');
        const tKey = String(rec.thread_key || fbid);
        if (!tKey) continue;
        if (fbid) igThreadFbidToKey.set(fbid, tKey);

        let avatarUrl = rec.thread_image_url || '';
        const userRefs = rec.users?.__refs || [];
        let fallbackName = '';
        for (const uRef of userRefs) {
          const ud = src.get(uRef);
          if (!ud) continue;
          if (!avatarUrl && ud.profile_pic_url) avatarUrl = ud.profile_pic_url;
          if (!fallbackName && (ud.full_name || ud.username)) fallbackName = ud.full_name || ud.username;
        }
        const name = rec.thread_title || fallbackName || '';
        pending.threads.set(tKey, {
          threadKey: tKey,
          name,
          avatarUrl,
          threadType: rec.is_group ? 2 : 1,
          transportKey: 'FBBroker',
          platform: 'instagram',
          lastActivityMs: Number(rec.last_activity_timestamp_ms) || 0,
          updatedAt: Date.now(),
        });
      }

      // Helper: bounded Relay-graph walker for Instagram SlideMessage content
      // Extracts direct media attachments, shared Reels/Posts/Stories (XMA), & admin/call notices.
      const IG_SKIP_KEYS = new Set([
        'sender',
        'user',
        'users',
        'author',
        'actor',
        'replied_to_message',
        'reply_to_message',
        'reactions',
        'thread',
        'edit_history',
        'slide_edit_history',
        'read_receipts',
        'seen_by',
        'profile_pic',
        'profile_pic_url',
        'profile_picture',
        'avatar',
        'favicon',
        'header_icon',
        'header_icon_url',
        'icon',
      ]);

      function isIgAvatarUrl(u) {
        return typeof u === 'string' && (/\/t51\.2885-19\//i.test(u) || /\/s(?:50|64|100|150)x(?:50|64|100|150)\//i.test(u));
      }

      function isHttpUrl(u) {
        return typeof u === 'string' && /^https?:\/\//i.test(u);
      }

      function pickBestCandidateUrl(arr) {
        if (!Array.isArray(arr)) return '';
        let best = '';
        let bestArea = -1;
        for (const item of arr) {
          const obj = item && item.__ref ? src.get(item.__ref) : item;
          if (!obj) continue;
          const u = obj.url || obj.uri || '';
          if (!isHttpUrl(u) || isIgAvatarUrl(u)) continue;
          const area = (Number(obj.width) || 0) * (Number(obj.height) || 0);
          if (area > bestArea) {
            bestArea = area;
            best = u;
          }
        }
        return best;
      }

      function walkSlideContent(rootNode) {
        const out = {
          typenames: [],
          mediaItems: [],
          images: [],
          videos: [],
          audios: [],
          actionUrls: [],
          titles: [],
          subtitles: [],
          adminTexts: [],
          filenames: [],
          shortcodes: [],
        };
        if (!rootNode || typeof rootNode !== 'object') return out;

        const seen = new Set();
        const stack = [{ node: rootNode, depth: 0 }];
        let visited = 0;

        while (stack.length && visited < 70) {
          const { node, depth } = stack.pop();
          if (!node || typeof node !== 'object' || seen.has(node)) continue;
          seen.add(node);
          visited++;

          const tn = typeof node.__typename === 'string' ? node.__typename : '';
          if (tn) out.typenames.push(tn);

          // Collect explicit attachment objects (direct photo/video/audio/file/sticker)
          const directPlayable =
            (isHttpUrl(node.attachment_cdn_url) && node.attachment_cdn_url) ||
            (isHttpUrl(node.playable_url) && node.playable_url) ||
            (isHttpUrl(node.video_url) && node.video_url) ||
            (isHttpUrl(node.audio_url) && node.audio_url) ||
            '';
          const directPreview =
            (isHttpUrl(node.preview_cdn_url) && node.preview_cdn_url) ||
            (isHttpUrl(node.preview_cdn_fallback_url) && node.preview_cdn_fallback_url) ||
            (isHttpUrl(node.preview_url) && node.preview_url) ||
            '';
          if (directPlayable || directPreview || node.attachment_fbid) {
            out.mediaItems.push({
              fbid: String(node.attachment_fbid || node.id || ''),
              attachmentType: Number(node.attachment_type) || 0,
              typename: tn,
              playableUrl: directPlayable,
              playableUrlFallback: isHttpUrl(node.attachment_cdn_fallback_url)
                ? node.attachment_cdn_fallback_url
                : isHttpUrl(node.playable_url_fallback)
                  ? node.playable_url_fallback
                  : '',
              previewUrl: directPreview,
              previewUrlFallback: isHttpUrl(node.preview_cdn_fallback_url) ? node.preview_cdn_fallback_url : '',
              filename: typeof node.filename === 'string' ? node.filename : '',
              mimeType: typeof node.mime_type === 'string' ? node.mime_type : '',
              filesize: Number(node.filesize) || 0,
              width: Number(node.preview_width || node.width) || 0,
              height: Number(node.preview_height || node.height) || 0,
              playableDurationMs: Number(node.playable_duration_ms || node.duration_ms) || 0,
            });
          }

          // Collect XDTMediaDict-style candidates
          const imgVers = node.image_versions2?.__ref ? src.get(node.image_versions2.__ref) : node.image_versions2;
          if (imgVers?.candidates) {
            const cands = imgVers.candidates.__refs ? imgVers.candidates.__refs.map((r) => src.get(r)) : imgVers.candidates;
            const u = pickBestCandidateUrl(cands);
            if (u) out.images.push(u);
          }
          if (node.video_versions) {
            const vCands = node.video_versions.__refs ? node.video_versions.__refs.map((r) => src.get(r)) : node.video_versions;
            const u = pickBestCandidateUrl(vCands);
            if (u) out.videos.push(u);
          }

          // Collect action/target URLs & shortcodes
          for (const k of ['target_url', 'action_url', 'cta_url', 'web_url', 'permalink', 'canonical_url', 'link_url', 'destination_url']) {
            if (isHttpUrl(node[k]) && !out.actionUrls.includes(node[k])) {
              out.actionUrls.push(node[k]);
            }
          }
          for (const k of ['code', 'shortcode']) {
            if (typeof node[k] === 'string' && /^[A-Za-z0-9_-]{6,20}$/.test(node[k]) && !out.shortcodes.includes(node[k])) {
              out.shortcodes.push(node[k]);
            }
          }

          // Collect titles, subtitles, filenames, admin texts
          for (const k of ['title_text', 'header_title_text', 'header_title', 'title', 'headline', 'owner_username', 'creator_username', 'media_owner_username']) {
            if (typeof node[k] === 'string' && node[k].trim() && !out.titles.includes(node[k].trim())) {
              out.titles.push(node[k].trim());
            }
          }
          for (const k of ['subtitle_text', 'header_subtitle_text', 'subtitle', 'body_text', 'caption_text', 'preview_extra_text', 'description']) {
            if (typeof node[k] === 'string' && node[k].trim() && !out.subtitles.includes(node[k].trim())) {
              out.subtitles.push(node[k].trim());
            }
          }
          for (const k of ['filename', 'file_name', 'document_name']) {
            if (typeof node[k] === 'string' && node[k].trim() && !out.filenames.includes(node[k].trim())) {
              out.filenames.push(node[k].trim());
            }
          }
          for (const k of ['admin_text', 'action_log_text', 'placeholder_text']) {
            if (typeof node[k] === 'string' && node[k].trim() && !out.adminTexts.includes(node[k].trim())) {
              out.adminTexts.push(node[k].trim());
            }
          }
          if (/Admin|ActionLog|Call|System/i.test(tn) && typeof node.text === 'string' && node.text.trim()) {
            out.adminTexts.push(node.text.trim());
          }

          // Collect generic uri / url on image/preview/media leaf records (never profile avatars)
          for (const k of ['preview_cdn_url', 'preview_url', 'image_url', 'media_url', 'uri', 'url']) {
            const val = node[k];
            if (!isHttpUrl(val) || isIgAvatarUrl(val)) continue;
            if (/^https?:\/\/(www\.)?instagram\.com\/(p|reel|reels|stories|tv)\//i.test(val)) {
              if (!out.actionUrls.includes(val)) out.actionUrls.push(val);
            } else if (/\.mp4(\?|$)|\/t50\.|video/i.test(val) || /Video|Clip/i.test(tn)) {
              if (!out.videos.includes(val)) out.videos.push(val);
            } else if (/\.(m4a|mp3|ogg|aac|wav|opus)(\?|$)|audio/i.test(val) || /Audio|Voice/i.test(tn)) {
              if (!out.audios.includes(val)) out.audios.push(val);
            } else if (/fbcdn\.net|cdninstagram\.com|scontent|fbsbx\.com/i.test(val)) {
              if (!out.images.includes(val)) out.images.push(val);
            }
          }

          if (depth >= 5) continue;

          // Traverse child refs
          for (const key of Object.keys(node)) {
            if (key.startsWith('__') || IG_SKIP_KEYS.has(key)) continue;
            if (/profile_pic|avatar|favicon|icon/i.test(key)) continue;
            const v = node[key];
            if (!v || typeof v !== 'object') continue;
            if (typeof v.__ref === 'string') {
              const target = src.get(v.__ref);
              if (target) stack.push({ node: target, depth: depth + 1 });
            } else if (Array.isArray(v.__refs)) {
              for (const r of v.__refs.slice(0, 12)) {
                const target = src.get(r);
                if (target) stack.push({ node: target, depth: depth + 1 });
              }
            } else if (Array.isArray(v)) {
              for (const el of v.slice(0, 12)) {
                if (el && typeof el === 'object') {
                  const target = el.__ref ? src.get(el.__ref) : el;
                  if (target) stack.push({ node: target, depth: depth + 1 });
                }
              }
            } else {
              stack.push({ node: v, depth: depth + 1 });
            }
          }
        }
        return out;
      }

      // Pass 3: Messages & Attachments (SlideMessage)
      const aliveNow = new Set();
      const aliveThreadKeys = new Set();
      const aliveOtids = new Set();
      const aliveOutgoingSigs = [];
      const aliveOutgoingMediaTs = [];
      for (const id of ids) {
        try {
          const rec = src.get(id);
          if (!rec || rec.__typename !== 'SlideMessage') continue;
          const mid = String(rec.message_id || rec.id || '');
          if (!mid) continue;
          const otid = String(rec.offline_threading_id || '');
          const isOptimistic =
            String(id).startsWith('client:') ||
            mid.startsWith('client:') ||
            Boolean(rec.is_optimistic) ||
            rec.send_status === 'SENDING' ||
            rec.send_status === 'PENDING' ||
            (otid && mid === otid);
          if (isOptimistic) {
            if (otid) aliveOtids.add(otid);
            continue;
          }
          aliveNow.add(mid);
          if (otid) aliveOtids.add(otid);

          const rawThread = String(rec.thread_fbid || '');
          const threadKey = igThreadFbidToKey.get(rawThread) || rawThread;
          if (threadKey) aliveThreadKeys.add(threadKey);
          const senderId = String(rec.sender_fbid || '');
          const tsMs = Number(rec.timestamp_ms || rec.client__timestamp_ms) || Date.now();
          const isUnsent = Boolean(rec.tombstone_reason);

          const content = getRef(rec.content);
          const cType = content?.__typename || '';
          const extracted = content ? walkSlideContent(content) : null;

          let text = typeof rec.text_body === 'string' && rec.text_body ? rec.text_body : null;
          if (!text && content && typeof content.text_body === 'string' && content.text_body) {
            text = content.text_body;
          }
          let isAdminMessage = false;
          if (!text && extracted?.adminTexts?.length) {
            text = extracted.adminTexts[0];
            isAdminMessage = true;
          } else if (!text && typeof rec.admin_text === 'string' && rec.admin_text.trim()) {
            text = rec.admin_text.trim();
            isAdminMessage = true;
          }

          const isOutgoing = Boolean(selfUserId && senderId && senderId === selfUserId);
          if (isOutgoing && !isUnsent) {
            if (text) aliveOutgoingSigs.push({ threadKey, text, tsMs });
            else aliveOutgoingMediaTs.push({ threadKey, tsMs });
          }
          const prevKnown = igKnownMsgs.get(mid);
          igKnownMsgs.set(mid, {
            threadKey,
            senderId,
            timestampMs: tsMs,
            isOutgoing,
            otid,
            text: text || prevKnown?.text || '',
            firstSeenAt: prevKnown?.firstSeenAt || Date.now(),
          });

          pending.messages.set(mid, {
            messageId: mid,
            threadKey,
            senderId,
            timestampMs: tsMs,
            text,
            isAdminMessage,
            isUnsent,
            unsentTimestampMs: isUnsent ? Date.now() : 0,
            offlineThreadingId: otid,
            editCount: Array.isArray(rec.slide_edit_history?.__refs) ? rec.slide_edit_history.__refs.length : 0,
            transportKey: 'FBBroker',
            platform: 'instagram',
            isOutgoing,
            stickerId: '',
          });

          if (!extracted || isAdminMessage) continue;

          const allTypesStr = [cType, ...extracted.typenames].join(' ');
          const isXmaLike = /XMA|Share|Clip|Reel|Story|Link|HScroll/i.test(allTypesStr);
          let emittedCount = 0;

          // 1. Direct media attachments (photos, videos, voice, stickers, GIFs, files)
          if (extracted.mediaItems.length && !isXmaLike) {
            let idx = 0;
            const seenItemKeys = new Set();
            for (const item of extracted.mediaItems) {
              const playable = item.playableUrl || item.previewUrl || '';
              const preview = item.previewUrl || item.previewUrlFallback || '';
              if (!playable && !preview) continue;
              const dedupKey = item.fbid || extractFilenameToken(playable) || extractFilenameToken(preview) || playable;
              if (seenItemKeys.has(dedupKey)) continue;
              seenItemKeys.add(dedupKey);
              const hintStr = `${item.typename} ${allTypesStr}`;
              const aType =
                item.attachmentType ||
                (/Audio|Voice/i.test(hintStr)
                  ? 5
                  : /Video/i.test(hintStr)
                    ? 4
                    : /Animated|Gif/i.test(hintStr)
                      ? 3
                      : /Sticker/i.test(hintStr)
                        ? 1
                        : /File|Document/i.test(hintStr)
                          ? 6
                          : 2);
              const category = classifyAttachment(aType, item.mimeType, item.filename);
              const fbid = item.fbid || `${mid}_att_${idx++}`;
              pending.attachments.set(`${mid}::${fbid}`, {
                messageId: mid,
                threadKey,
                attachmentFbid: fbid,
                attachmentType: aType,
                category,
                filename: item.filename || '',
                mimeType: item.mimeType || '',
                filesize: item.filesize || 0,
                width: item.width || 0,
                height: item.height || 0,
                playableDurationMs: item.playableDurationMs || 0,
                previewUrl: preview,
                previewUrlFallback: item.previewUrlFallback || '',
                playableUrl: playable,
                playableUrlFallback: item.playableUrlFallback || '',
                dashManifest: '',
                titleText: '',
                subtitleText: '',
                actionUrl: '',
              });
              emittedCount++;
            }
          }

          // 2. XMA / Shared Reels / Posts / Stories / Links
          if (emittedCount === 0 && (isXmaLike || extracted.actionUrls.length || extracted.shortcodes.length)) {
            const prevUrl =
              extracted.images[0] ||
              extracted.mediaItems.find((m) => m.previewUrl)?.previewUrl ||
              extracted.mediaItems.find((m) => m.playableUrl && !/\.mp4/i.test(m.playableUrl))?.playableUrl ||
              '';
            const videoUrl =
              extracted.videos[0] ||
              extracted.mediaItems.find((m) => /\.mp4/i.test(m.playableUrl))?.playableUrl ||
              '';
            const actionUrl =
              extracted.actionUrls[0] ||
              (extracted.shortcodes[0] ? `https://www.instagram.com/reel/${extracted.shortcodes[0]}/` : '');
            const title =
              extracted.titles[0] ||
              (/Reel|Clip/i.test(allTypesStr)
                ? 'Reel Instagram được chia sẻ'
                : /Story/i.test(allTypesStr)
                  ? 'Story Instagram được chia sẻ'
                  : 'Bài viết / liên kết được chia sẻ');
            const sub = extracted.subtitles[0] || '';
            if (prevUrl || videoUrl || actionUrl || title) {
              const fbid = `xma_${mid}`;
              pending.attachments.set(`${mid}::${fbid}`, {
                messageId: mid,
                threadKey,
                attachmentFbid: fbid,
                attachmentType: 7,
                category: 'xma',
                filename: '',
                mimeType: '',
                filesize: 0,
                width: 0,
                height: 0,
                playableDurationMs: 0,
                previewUrl: prevUrl,
                previewUrlFallback: '',
                playableUrl: videoUrl,
                playableUrlFallback: '',
                dashManifest: '',
                titleText: title,
                subtitleText: sub,
                actionUrl,
              });
              emittedCount++;
            }
          }

          // 3. Fallback direct media extracted from nested Relay nodes (e.g. SlidePhotoContent / SlideVoiceContent)
          if (emittedCount === 0 && (extracted.videos.length || extracted.audios.length || extracted.images.length)) {
            const isAudio = extracted.audios.length > 0 || /Audio|Voice/i.test(allTypesStr);
            const isVideo = !isAudio && (extracted.videos.length > 0 || /Video/i.test(allTypesStr));
            const aType = isAudio ? 5 : isVideo ? 4 : /Animated|Gif/i.test(allTypesStr) ? 3 : /Sticker/i.test(allTypesStr) ? 1 : 2;
            const category = classifyAttachment(aType, '', extracted.filenames[0] || '');
            const playable = isAudio ? extracted.audios[0] || '' : isVideo ? extracted.videos[0] || '' : extracted.images[0] || '';
            const preview = extracted.images[0] || '';
            if (playable || preview) {
              const fbid = `ig_${mid}`;
              pending.attachments.set(`${mid}::${fbid}`, {
                messageId: mid,
                threadKey,
                attachmentFbid: fbid,
                attachmentType: aType,
                category,
                filename: extracted.filenames[0] || '',
                mimeType: '',
                filesize: 0,
                width: 0,
                height: 0,
                playableDurationMs: 0,
                previewUrl: preview,
                previewUrlFallback: '',
                playableUrl: playable || preview,
                playableUrlFallback: '',
                dashManifest: '',
                titleText: '',
                subtitleText: '',
                actionUrl: '',
              });
              emittedCount++;
            }
          }

          // 4. Last-resort non-text content stub so attachments never render as blank ghost bubbles
          if (emittedCount === 0 && !text && !isUnsent && cType && !/Text|Tombstone/i.test(cType)) {
            const label = /Audio|Voice/i.test(allTypesStr)
              ? 'Tin nhắn thoại'
              : /Video|Reel|Clip/i.test(allTypesStr)
                ? 'Video / Reel đính kèm'
                : /Story/i.test(allTypesStr)
                  ? 'Story được chia sẻ'
                  : /Photo|Image|Media/i.test(allTypesStr)
                    ? 'Hình ảnh đính kèm'
                    : /Call/i.test(allTypesStr)
                      ? 'Cuộc gọi'
                      : 'Tệp đính kèm Instagram';
            const fbid = `stub_${mid}`;
            pending.attachments.set(`${mid}::${fbid}`, {
              messageId: mid,
              threadKey,
              attachmentFbid: fbid,
              attachmentType: 7,
              category: 'xma',
              filename: '',
              mimeType: '',
              filesize: 0,
              width: 0,
              height: 0,
              playableDurationMs: 0,
              previewUrl: '',
              previewUrlFallback: '',
              playableUrl: '',
              playableUrlFallback: '',
              dashManifest: '',
              titleText: extracted.titles[0] || label,
              subtitleText: extracted.subtitles[0] || '',
              actionUrl: extracted.actionUrls[0] || '',
            });
          }
        } catch {}
      }

      // Pass 4: Detect messages that vanished from an actively mounted IG thread (unsent on IG!)
      // Guard against: (1) Relay GC of unmounted threads, (2) optimistic send -> confirmed server ID swaps!
      if (aliveNow.size > 0) {
        const nowMs = Date.now();
        for (const [mid, info] of igKnownMsgs) {
          if (!aliveNow.has(mid) && aliveThreadKeys.has(info.threadKey)) {
            const supersededByOtid = Boolean(info.otid && aliveOtids.has(info.otid));
            const supersededByOutgoingEcho = Boolean(
              info.isOutgoing &&
              (info.text
                ? aliveOutgoingSigs.some(
                    (s) =>
                      s.threadKey === info.threadKey &&
                      s.text === info.text &&
                      Math.abs(s.tsMs - info.timestampMs) <= 120_000
                  )
                : aliveOutgoingMediaTs.some(
                    (s) => s.threadKey === info.threadKey && Math.abs(s.tsMs - info.timestampMs) <= 15_000
                  ))
            );
            const freshGraceMs = info.text ? 3500 : 15_000;
            const tooFreshOutgoing = Boolean(info.isOutgoing && nowMs - (info.firstSeenAt || 0) < freshGraceMs);
            igKnownMsgs.delete(mid);
            if (supersededByOtid || supersededByOutgoingEcho || tooFreshOutgoing) {
              continue;
            }
            pending.messages.set(mid, {
              messageId: mid,
              threadKey: info.threadKey,
              senderId: info.senderId,
              timestampMs: info.timestampMs,
              text: null,
              isUnsent: true,
              unsentTimestampMs: nowMs,
              transportKey: 'FBBroker',
              platform: 'instagram',
              isOutgoing: info.isOutgoing,
            });
          }
        }
      }

      scheduleFlush();
    } catch {}
  }

  function scheduleInstagramRelayScan() {
    if (igScanTimer) return;
    igScanTimer = setTimeout(() => {
      igScanTimer = null;
      scanInstagramRelayStore();
    }, 260);
  }

  function tryConnectInstagramRelay() {
    if (CURRENT_PLATFORM !== 'instagram' || igRelayStore) return;
    igRelayAttempts++;
    const env = findRelayEnvironment();
    if (env) {
      igRelayStore = env.getStore();
      if (igRelayStore && typeof igRelayStore.notify === 'function' && !igRelayStore.__metakitHooked) {
        const origNotify = igRelayStore.notify.bind(igRelayStore);
        igRelayStore.notify = function (...args) {
          const res = origNotify(...args);
          scheduleInstagramRelayScan();
          return res;
        };
        igRelayStore.__metakitHooked = true;
      }
      scanInstagramRelayStore();
      return;
    }
    if (igRelayAttempts < 30) {
      setTimeout(tryConnectInstagramRelay, Math.min(3500, 400 * igRelayAttempts));
    }
  }

  // --- 8. Fast Root React Container Fiber Scanner (works around Meta's __ext DOM wrapper!) ---
  // In ONE ~15ms pass, finds:
  //   (A) Visible Unsent Message bubbles -> tags exact DOM host element for Shadow DOM restore card
  //   (B) Visible Attachment components -> captures E2EE data:image/... & blob:... media directly!
  //   (C) Open MWMessageScrollList instances -> triggers auto-fetch of older message pages!
  const capturedMediaKeys = new Set(); // `${attId}::${srcKey}`
  const voiceUrlGetters = new Map(); // attachmentFbid -> { getPlayableUrl, attachment }
  const taggedUnsentAnchors = new WeakMap(); // el -> { slotId, messageId }
  const autoFetchCountByList = new WeakMap(); // fiber/list -> pagesFetched
  let lastAutoFetchAt = 0;
  let slotSeq = 0;
  let fiberScanTimer = null;

  function getReactRootFiber() {
    const mount =
      document.querySelector('[id^="mount_0_0"]') ||
      document.getElementById('facebook') ||
      document.body?.firstElementChild;
    if (!mount) return null;
    const keys = Object.getOwnPropertyNames(mount);
    for (const k of keys) {
      if (k.startsWith('__reactContainer$') || k.startsWith('__reactFiber$')) {
        const val = mount[k];
        return val && val.current ? val.current : val;
      }
    }
    return null;
  }

  function firstHostElement(fiber) {
    if (!fiber) return null;
    if (fiber.stateNode instanceof Element) return fiber.stateNode;
    // Bounded BFS inside fiber.child subtree (handles Fragments, Suspense, Context providers with null first-child)
    const queue = [];
    if (fiber.child) queue.push(fiber.child);
    let steps = 0;
    while (queue.length && steps < 80) {
      const cur = queue.shift();
      steps++;
      if (!cur) continue;
      if (cur.stateNode instanceof Element) return cur.stateNode;
      if (cur.child) queue.push(cur.child);
      if (cur.sibling) queue.push(cur.sibling);
    }
    return null;
  }

  function dataUriToBlob(dataUri) {
    try {
      const comma = dataUri.indexOf(',');
      if (comma === -1) return null;
      const header = dataUri.slice(5, comma);
      const isBase64 = header.includes(';base64');
      const mime = header.split(';')[0] || 'application/octet-stream';
      const body = dataUri.slice(comma + 1);
      if (isBase64) {
        const bin = atob(body);
        const bytes = new Uint8Array(bin.length);
        for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
        return new Blob([bytes], { type: mime });
      }
      return new Blob([decodeURIComponent(body)], { type: mime });
    } catch {
      return null;
    }
  }

  async function captureAttachmentFromHost(att, hostEl) {
    if (!att || !att.messageId || !att.attachmentFbid || !hostEl) return;
    const attId = `${att.messageId}::${att.attachmentFbid}`;
    if (capturedMediaKeys.has(attId)) return;

    const mediaEls = [];
    const sel = 'img[src], video[src], video source[src], audio[src], a[href^="blob:"]';
    if (hostEl.matches?.(sel)) mediaEls.push(hostEl);
    hostEl.querySelectorAll(sel).forEach((el) => mediaEls.push(el));
    if (!mediaEls.length) return;

    for (const el of mediaEls) {
      const url = el.getAttribute('src') || el.getAttribute('href') || '';
      if (!url) continue;

      if (url.startsWith('data:')) {
        const blob = dataUriToBlob(url);
        if (!blob || blob.size < 200) continue; // skip tiny 1x1 placeholders
        capturedMediaKeys.add(attId);
        emitE2EEBlob(att, blob, el.tagName === 'IMG' && i64ToNumber(att.attachmentType) === 4);
        return;
      }

      if (url.startsWith('blob:')) {
        let blob = blobCache.get(url)?.blob || null;
        if (!blob) {
          try {
            const resp = await fetch(url);
            if (resp.ok) blob = await resp.blob();
          } catch {}
        }
        if (!blob || blob.size === 0) continue;
        capturedMediaKeys.add(attId);
        emitE2EEBlob(att, blob, el.tagName === 'IMG' && i64ToNumber(att.attachmentType) === 4);
        blobCache.delete(url);
        return;
      }

      if (/^https?:\/\//i.test(url) && !att.playableUrl && !att.previewUrl) {
        capturedMediaKeys.add(attId);
        const rec = serializeAttachment(att);
        if (rec) {
          rec.previewUrl = url;
          if (el.tagName === 'IMG' || el.tagName === 'VIDEO' || el.tagName === 'AUDIO') {
            rec.playableUrl = url;
          }
          pending.attachments.set(attId, rec);
          scheduleFlush();
        }
        return;
      }
    }
  }

  function emitE2EEBlob(att, blob, isPreview) {
    const rec = serializeAttachment(att);
    if (!rec) return;
    if (!rec.mimeType && blob.type) rec.mimeType = blob.type;
    if (!rec.filesize) rec.filesize = blob.size;
    const attId = `${rec.messageId}::${rec.attachmentFbid}`;
    pending.attachments.set(attId, rec);
    flushPending();

    const blobKey = isPreview ? `prev:${rec.attachmentFbid}` : (rec.category === 'sticker' ? `sticker:${rec.attachmentFbid}` : `att:${rec.attachmentFbid}`);
    try {
      window.postMessage(
        {
          source: MSG_SRC_MAIN,
          type: 'E2EE_BLOB',
          payload: {
            attachmentId: attId,
            blobKey,
            mimeType: blob.type || rec.mimeType || 'application/octet-stream',
            filename: rec.filename || '',
            size: blob.size,
            isPreview: Boolean(isPreview),
            blob,
          },
        },
        '*'
      );
    } catch {}
  }

  // Extract best progressive HD/SD MP4 URL from Facebook's CoreVideoPlayer.react implementations array or Reels video props
  function extractCoreVideoInfo(props) {
    if (!props || typeof props !== 'object') return null;
    let hdSrc = '';
    let sdSrc = '';
    let fallbackSrc = '';
    if (Array.isArray(props.implementations)) {
      for (const impl of props.implementations) {
        const d = impl?.data;
        if (!d || typeof d !== 'object') continue;
        if (!hdSrc && typeof d.hdSrc === 'string' && /^https?:\/\//i.test(d.hdSrc)) hdSrc = d.hdSrc;
        if (!sdSrc && typeof d.sdSrc === 'string' && /^https?:\/\//i.test(d.sdSrc)) sdSrc = d.sdSrc;
        if (!fallbackSrc && typeof d.src === 'string' && /^https?:\/\//i.test(d.src)) fallbackSrc = d.src;
      }
    }
    for (const k of ['browser_native_hd_url', 'playable_url_quality_hd', 'hdSrc']) {
      if (!hdSrc && typeof props[k] === 'string' && /^https?:\/\//i.test(props[k])) hdSrc = props[k];
    }
    for (const k of ['browser_native_sd_url', 'playable_url', 'sdSrc']) {
      if (!sdSrc && typeof props[k] === 'string' && /^https?:\/\//i.test(props[k])) sdSrc = props[k];
    }
    const url = hdSrc || sdSrc || fallbackSrc;
    if (!url) return null;
    const videoId = String(
      props.coreVideoPlayerMetaData?.videoFBID ||
      props.coreVideoPlayerMetaData?.videoId ||
      props.videoId ||
      props.videoFBID ||
      ''
    );
    return { url, videoId, isHd: Boolean(hdSrc) };
  }

  // O(videos * 60) upward fiber walk from live <video> DOM nodes -> ALWAYS tags SPA-navigated Reels/Watch videos
  // even when Newsfeed has >100,000 background fibers that exceed MAX_VISITS!
  function tagVideoElementFromFiber(videoEl) {
    if (!videoEl || videoEl.tagName !== 'VIDEO') return null;
    const keys = Object.getOwnPropertyNames(videoEl);
    let fk = '';
    for (const k of keys) {
      if (k.startsWith('__reactFiber$') || k.startsWith('__reactInternalInstance$')) {
        fk = k;
        break;
      }
    }
    if (!fk) return null;
    let f = videoEl[fk];
    for (let hop = 0; hop < 60 && f; hop++, f = f.return) {
      const p = f.memoizedProps;
      if (!p || typeof p !== 'object') continue;
      const vInfo = extractCoreVideoInfo(p) || (p.videoData ? extractCoreVideoInfo(p.videoData) : null);
      if (vInfo) {
        if (videoEl.getAttribute('data-fbus-vid-url') !== vInfo.url) {
          videoEl.setAttribute('data-fbus-vid-url', vInfo.url);
          if (vInfo.videoId) videoEl.setAttribute('data-fbus-vid-id', vInfo.videoId);
        }
        return vInfo;
      }
    }
    return null;
  }

  function tagAllDomVideos() {
    let tagged = 0;
    try {
      const vids = document.querySelectorAll('video');
      for (const v of vids) {
        if (tagVideoElementFromFiber(v)) tagged++;
      }
    } catch {}
    return tagged;
  }

  // Find the exact inner rounded tombstone pill <div> inside an unsent MWMessageRow so we can edit it in-place!
  function findTombstonePill(rowEl) {
    if (!rowEl) return null;
    const walker = document.createTreeWalker(rowEl, NodeFilter.SHOW_TEXT);
    let node;
    let textParent = null;
    while ((node = walker.nextNode())) {
      const t = (node.nodeValue || '').trim();
      if (t.length >= 6 && /đã xóa|đã thu hồi|unsent|deleted a message|removed a message/i.test(t)) {
        textParent = node.parentElement;
        break;
      }
    }
    if (textParent) {
      let cur = textParent;
      for (let i = 0; i < 6 && cur && cur !== rowEl; i++, cur = cur.parentElement) {
        if (cur.tagName !== 'DIV') continue;
        const cs = getComputedStyle(cur);
        const rad = parseFloat(cs.borderTopLeftRadius) || 0;
        const hasBox =
          rad >= 10 ||
          (cs.borderWidth && parseFloat(cs.borderWidth) > 0) ||
          (cs.backgroundColor && cs.backgroundColor !== 'rgba(0, 0, 0, 0)' && cs.backgroundColor !== 'transparent');
        if (hasBox) return cur;
      }
      if (textParent.parentElement && textParent.parentElement !== rowEl) {
        return textParent.parentElement;
      }
    }
    return rowEl;
  }

  function runFiberScan({ manualFetch = false } = {}) {
    fiberScanTimer = null;
    if (!settings.enabled && !settings.showMediaDownloadButtons) return;

    // Always tag live <video> elements via fast upward fiber walk FIRST (immune to Newsfeed MAX_VISITS truncation!)
    if (CURRENT_PLATFORM === 'facebook' && settings.showMediaDownloadButtons) {
      tagAllDomVideos();
    }

    const rootFiber = getReactRootFiber();
    if (!rootFiber) return;

    const stack = [rootFiber];
    let visited = 0;
    const MAX_VISITS = 55000;
    const foundUnsent = [];
    const seenUnsentMids = new Set();
    const scrollListsToFetch = [];

    while (stack.length && visited < MAX_VISITS) {
      const f = stack.pop();
      if (!f) continue;
      visited++;

      const p = f.memoizedProps;
      const rawType = f.type;
      const tn =
        (rawType && typeof rawType === 'object' && (rawType.displayName || rawType.type?.displayName || rawType.type?.name)) ||
        (typeof rawType === 'function' && (rawType.displayName || rawType.name)) ||
        '';
      const typeStr = typeof tn === 'string' ? tn : '';

      if (p && typeof p === 'object') {
        // (A) Unsent message component — match ONLY ONE canonical row element per messageId!
        if (
          settings.enabled &&
          p.message &&
          p.message.messageId &&
          p.message.isUnsent === true &&
          (typeStr.includes('MWMessageRow') ||
            typeStr.includes('MWPMessageListRowWithKeyboardInteractions'))
        ) {
          const mid = String(p.message.messageId);
          if (!seenUnsentMids.has(mid)) {
            const escapedMid = CSS.escape(mid);
            // Global DOM dedup: NEVER tag a second element if this messageId is already tagged or mounted!
            if (
              document.querySelector(`[data-fbus-mid="${escapedMid}"]`) ||
              document.querySelector(`.fbus-inline-host[data-fbus-mid="${escapedMid}"]`)
            ) {
              seenUnsentMids.add(mid);
            } else {
              const rowAnchor = firstHostElement(f);
              const anchor = findTombstonePill(rowAnchor);
              if (anchor && !taggedUnsentAnchors.has(anchor) && !anchor.hasAttribute('data-fbus-mid')) {
                seenUnsentMids.add(mid);
                const senderId = i64ToString(p.message.senderId);
                const isOut = selfUserId
                  ? senderId === selfUserId
                  : Boolean(p.outgoing ?? p.isOutgoing);
                const slotId = `fbus_${++slotSeq}`;
                anchor.setAttribute('data-fbus-slot', slotId);
                anchor.setAttribute('data-fbus-mid', mid);
                anchor.setAttribute('data-fbus-out', isOut ? '1' : '0');
                anchor.setAttribute('data-fbus-pill', anchor !== rowAnchor ? '1' : '0');
                taggedUnsentAnchors.set(anchor, { slotId, messageId: mid });
                foundUnsent.push({
                  slotId,
                  messageId: mid,
                  threadKey: i64ToString(p.message.threadKey),
                  outgoing: isOut,
                  unsentTimestampMs: i64ToNumber(p.message.unsentTimestampMs),
                });
              }
            }
          }
        }

        // (B) Attachment component -> capture E2EE data: / blob: media (both singular p.attachment & array p.attachments!)
        if (
          settings.enabled &&
          p.attachment &&
          p.attachment.attachmentFbid &&
          p.attachment.messageId &&
          !capturedMediaKeys.has(`${p.attachment.messageId}::${p.attachment.attachmentFbid}`) &&
          (typeStr.includes('MWV2ChatImage') ||
            typeStr.includes('MWV2ChatVideo') ||
            typeStr.includes('MWV2ChatFile') ||
            typeStr.includes('MWV2Sticker') ||
            typeStr.includes('MWMessageListAttachment') ||
            typeStr.includes('MWMessageImage') ||
            typeStr.includes('MWFilePressable') ||
            typeStr.includes('MWXMAAttachment'))
        ) {
          const hostEl = firstHostElement(f);
          if (hostEl) {
            captureAttachmentFromHost(p.attachment, hostEl).catch(() => {});
          }
        } else if (
          Array.isArray(p.attachments) &&
          p.attachments.length > 0 &&
          typeStr.includes('MWMessageRowAttachment')
        ) {
          const hostEl = firstHostElement(f);
          if (hostEl) {
            for (const att of p.attachments) {
              if (!att || !att.attachmentFbid || !att.messageId) continue;
              const attType = i64ToNumber(att.attachmentType);
              // Tag voice/audio messages on MWMessageRowAttachment (works for both E2EE & Cloud even if inner audio component name is minified!)
              if ((attType === 5 || attType === 12) && !hostEl.hasAttribute('data-fbus-voice-fbid')) {
                const audioUrl =
                  (typeof att.playableUrl === 'string' && att.playableUrl) ||
                  (typeof att.playableUrlFallback === 'string' && att.playableUrlFallback) ||
                  (typeof att.localPlayableUrl === 'string' && att.localPlayableUrl) ||
                  '';
                const mime = att.playableUrlMimeType || att.attachmentMimeType || 'audio/mp4';
                const fname = typeof att.filename === 'string' ? unvaultText(att.filename, att.transportKey === 'WhatsApp') : '';
                hostEl.setAttribute('data-fbus-voice-fbid', String(att.attachmentFbid));
                hostEl.setAttribute('data-fbus-voice-mid', String(att.messageId || ''));
                hostEl.setAttribute('data-fbus-voice-mime', mime);
                if (audioUrl) hostEl.setAttribute('data-fbus-voice-url', audioUrl);
                if (fname) hostEl.setAttribute('data-fbus-voice-name', fname);
              }
              if (settings.enabled && !capturedMediaKeys.has(`${att.messageId}::${att.attachmentFbid}`)) {
                captureAttachmentFromHost(att, hostEl).catch(() => {});
              }
            }
          }
        }

        // (C) Messenger Voice Clip (MWAudioPlayer / MWMessageListAttachmentAudio) -> register E2EE decryptor & tag host
        if (
          p.attachment &&
          p.attachment.attachmentFbid &&
          (typeof p.getPlayableUrl === 'function' ||
            typeStr.includes('MWAudioPlayer') ||
            typeStr.includes('MWMessageListAttachmentAudio'))
        ) {
          const att = p.attachment;
          const fbid = String(att.attachmentFbid);
          if (typeof p.getPlayableUrl === 'function') {
            voiceUrlGetters.set(fbid, { getPlayableUrl: p.getPlayableUrl, attachment: att });
          }
          const hostEl = firstHostElement(f);
          if (hostEl && !hostEl.hasAttribute('data-fbus-voice-fbid')) {
            const audioUrl =
              (typeof att.playableUrl === 'string' && att.playableUrl) ||
              (typeof att.playableUrlFallback === 'string' && att.playableUrlFallback) ||
              (typeof att.localPlayableUrl === 'string' && att.localPlayableUrl) ||
              '';
            const mime = att.playableUrlMimeType || att.attachmentMimeType || 'audio/mp4';
            const fname = typeof att.filename === 'string' ? unvaultText(att.filename, att.transportKey === 'WhatsApp') : '';
            hostEl.setAttribute('data-fbus-voice-fbid', fbid);
            hostEl.setAttribute('data-fbus-voice-mid', String(att.messageId || ''));
            hostEl.setAttribute('data-fbus-voice-mime', mime);
            if (audioUrl) hostEl.setAttribute('data-fbus-voice-url', audioUrl);
            if (fname) hostEl.setAttribute('data-fbus-voice-name', fname);
          }
        }

        // (D) Facebook Video Player (CoreVideoPlayer.react -> Posts, Reels, Stories, Comments, Watch!)
        if (typeStr.includes('CoreVideoPlayer') && Array.isArray(p.implementations)) {
          const vInfo = extractCoreVideoInfo(p);
          if (vInfo) {
            const hostEl = firstHostElement(f);
            const videoEl = hostEl ? (hostEl.tagName === 'VIDEO' ? hostEl : hostEl.querySelector('video')) : null;
            const target = videoEl || hostEl;
            if (target && target.getAttribute('data-fbus-vid-url') !== vInfo.url) {
              target.setAttribute('data-fbus-vid-url', vInfo.url);
              if (vInfo.videoId) target.setAttribute('data-fbus-vid-id', vInfo.videoId);
            }
          }
        }

        // (E) MWMessageScrollList -> Auto-Fetch older messages without touching scroll position!
        if (
          typeStr.includes('MWMessageScrollList') &&
          p.hasPrevious === true &&
          !p.isLoadingPrevious &&
          typeof p.loadPrevious === 'function'
        ) {
          scrollListsToFetch.push({ fiber: f, loadPrevious: p.loadPrevious, itemCount: Array.isArray(p.items) ? p.items.length : 0 });
        }
      }

      if (f.sibling) stack.push(f.sibling);
      if (f.child) stack.push(f.child);
    }

    if (foundUnsent.length) {
      window.postMessage(
        {
          source: MSG_SRC_MAIN,
          type: 'UNSENT_ROWS_FOUND',
          payload: foundUnsent,
        },
        '*'
      );
    }

    // Notify content.js to refresh native Facebook Voice / Story / Post / Comment download buttons
    window.postMessage({ source: MSG_SRC_MAIN, type: 'MEDIA_DOM_UPDATED' }, '*');

    // Trigger gentle throttled auto-fetch on open Messenger conversations
    if (settings.enabled && scrollListsToFetch.length && (manualFetch || settings.autoFetchEnabled)) {
      const now = Date.now();
      const maxPages = Math.max(1, Number(settings.autoFetchPages) || 3);
      if (manualFetch || now - lastAutoFetchAt >= 1800) {
        let fetchedAny = false;
        for (const sl of scrollListsToFetch) {
          // Track per-list fetched pages on the underlying fiber/alternate pair
          const prevCount =
            autoFetchCountByList.get(sl.fiber) ||
            (sl.fiber.alternate ? autoFetchCountByList.get(sl.fiber.alternate) : 0) ||
            0;
          if (manualFetch || prevCount < maxPages) {
            try {
              sl.loadPrevious();
              autoFetchCountByList.set(sl.fiber, prevCount + 1);
              if (sl.fiber.alternate) autoFetchCountByList.set(sl.fiber.alternate, prevCount + 1);
              fetchedAny = true;
            } catch {}
          }
        }
        if (fetchedAny) {
          lastAutoFetchAt = now;
          // Schedule follow-up scan after fetched page renders to capture new media & check next page
          setTimeout(() => scheduleFiberScan(), 2000);
        }
      }
    }
  }

  function scheduleFiberScan() {
    if (fiberScanTimer) return;
    fiberScanTimer = setTimeout(() => {
      if (typeof requestIdleCallback === 'function') {
        requestIdleCallback(() => runFiberScan({ manualFetch: false }), { timeout: 800 });
      } else {
        runFiberScan({ manualFetch: false });
      }
    }, 350);
  }

  // Trigger background LS range fetch for non-open recent FBBroker threads as well
  async function triggerBackgroundThreadFetch() {
    runFiberScan({ manualFetch: true });
    await scanAllReStoreTables();

    // Also try LSIssueMessagesRangeQuery on up to 5 threads that have hasMoreBefore === true
    if (!lsDb) return;
    try {
      const LSFactory = window.require('LSFactory');
      const LSIssueMessagesRangeQueryStoredProcedure = window.require('LSIssueMessagesRangeQueryStoredProcedure');
      const i64 = window.require('I64');
      if (!LSFactory || !LSIssueMessagesRangeQueryStoredProcedure || !i64) return;

      const rangesTable = lsDb.tables.messages_ranges_v2__generated;
      if (!rangesTable) return;
      const targets = [];
      const it = rangesTable.entries();
      for (let i = 0; i < 40 && targets.length < 5; i++) {
        const r = await it.next();
        if (r.done) break;
        const v = r.value?.[1];
        if (v && v.hasMoreBefore && !v.isLoadingBefore && v.threadKey && v.minTimestampMs) {
          targets.push({ threadKey: v.threadKey, minTimestampMs: v.minTimestampMs });
        }
      }
      if (!targets.length) return;

      const ls = LSFactory(lsDb);
      for (const t of targets) {
        try {
          await LSIssueMessagesRangeQueryStoredProcedure(ls, {
            threadKey: t.threadKey,
            referenceTimestampMs: t.minTimestampMs,
            direction: i64.cast([0, 0]), // 0 = before (older messages)
          });
          await new Promise((r) => setTimeout(r, 900));
        } catch {}
      }
    } catch {}
  }

  // Observe DOM mutations inside body (debounced -> triggers lightweight Fiber scan)
  function startObserver() {
    if (!document.body) {
      document.addEventListener('DOMContentLoaded', startObserver, { once: true });
      return;
    }
    const observer = new MutationObserver((mutations) => {
      for (const m of mutations) {
        if (m.type === 'childList' && m.addedNodes.length > 0) {
          for (const n of m.addedNodes) {
            if (n.nodeType === 1 && !n.classList?.contains('fbus-inline-host')) {
              scheduleFiberScan();
              return;
            }
          }
        }
      }
    });

    observer.observe(document.body, {
      childList: true,
      subtree: true,
    });

    scheduleFiberScan();
  }

  // Commands from content.js (ISOLATED)
  window.addEventListener('message', (ev) => {
    if (ev.source !== window || !ev.data || ev.data.source !== MSG_SRC_ISO) return;
    if (ev.data.type === 'RESCAN_DOM') {
      if (CURRENT_PLATFORM === 'facebook') tagAllDomVideos();
      scheduleFiberScan();
    } else if (ev.data.type === 'TAG_VIDEOS_NOW') {
      if (CURRENT_PLATFORM === 'facebook') tagAllDomVideos();
      if (ev.data.reqId) {
        window.postMessage({ source: MSG_SRC_MAIN, type: 'VIDEOS_TAGGED', reqId: ev.data.reqId }, '*');
      }
    } else if (ev.data.type === 'SYNC_SETTINGS' && ev.data.settings) {
      Object.assign(settings, ev.data.settings);
      persistPrivacyMirror();
      if (settings.blockSeen || settings.blockTyping) tryHookMawBridge();
      if (settings.autoFetchEnabled) scheduleFiberScan();
    } else if (ev.data.type === 'TRIGGER_FETCH_MORE') {
      if (CURRENT_PLATFORM === 'instagram') {
        scanInstagramRelayStore();
      }
      triggerBackgroundThreadFetch().catch(() => {});
    } else if (ev.data.type === 'RESOLVE_VOICE_URL' && ev.data.reqId && ev.data.fbid) {
      const { reqId, fbid } = ev.data;
      (async () => {
        try {
          let entry = voiceUrlGetters.get(String(fbid));
          if (!entry) {
            runFiberScan();
            entry = voiceUrlGetters.get(String(fbid));
          }
          let url = '';
          let mimeType = '';
          if (entry && typeof entry.getPlayableUrl === 'function') {
            try {
              const res = await entry.getPlayableUrl(entry.attachment);
              if (typeof res === 'string' && res) url = res;
            } catch {
              try {
                const res2 = await entry.getPlayableUrl();
                if (typeof res2 === 'string' && res2) url = res2;
              } catch {}
            }
            mimeType = entry.attachment?.playableUrlMimeType || entry.attachment?.attachmentMimeType || 'audio/mp4';
            // Also cache decrypted E2EE voice blob into IndexedDB for Vault / unsend recovery!
            if (url && (url.startsWith('blob:') || url.startsWith('data:'))) {
              try {
                const resp = await fetch(url);
                if (resp.ok) {
                  const blob = await resp.blob();
                  if (blob.size > 0) {
                    mimeType = blob.type || mimeType;
                    const attKey = entry.attachment?.messageId
                      ? `${entry.attachment.messageId}::${fbid}`
                      : '';
                    window.postMessage({
                      source: MSG_SRC_MAIN,
                      type: 'E2EE_BLOB',
                      payload: {
                        attachmentId: attKey,
                        blobKey: `att:${fbid}`,
                        mimeType,
                        filename: entry.attachment?.filename || `voice_${fbid}.m4a`,
                        size: blob.size,
                        isPreview: false,
                        blob,
                      },
                    }, '*');
                  }
                }
              } catch {}
            }
          }
          window.postMessage({ source: MSG_SRC_MAIN, type: 'VOICE_URL_RESOLVED', reqId, fbid, url, mimeType }, '*');
        } catch {
          window.postMessage({ source: MSG_SRC_MAIN, type: 'VOICE_URL_RESOLVED', reqId, fbid, url: '', mimeType: '' }, '*');
        }
      })();
    } else if (ev.data.type === 'RESOLVE_IG_MEDIA' && ev.data.reqId) {
      const { reqId, pk, shortcode, imgSrc, isVideoHint } = ev.data;
      try {
        const result = resolveInstagramRelayMedia({ pk, shortcode, imgSrc, isVideoHint });
        window.postMessage({ source: MSG_SRC_MAIN, type: 'IG_MEDIA_RESOLVED', reqId, result }, '*');
      } catch {
        window.postMessage({ source: MSG_SRC_MAIN, type: 'IG_MEDIA_RESOLVED', reqId, result: null }, '*');
      }
    } else if (ev.data.type === 'RESOLVE_ALBUM_MEDIA' && ev.data.reqId) {
      const { reqId, shortcode, imgSrc, postHint } = ev.data;
      try {
        const items = CURRENT_PLATFORM === 'instagram'
          ? resolveInstagramCarouselSlides({ shortcode, imgSrc })
          : resolveFacebookPostAlbum({ imgSrc, postHint });
        window.postMessage({ source: MSG_SRC_MAIN, type: 'ALBUM_MEDIA_RESOLVED', reqId, items }, '*');
      } catch {
        window.postMessage({ source: MSG_SRC_MAIN, type: 'ALBUM_MEDIA_RESOLVED', reqId, items: [] }, '*');
      }
    } else if (ev.data.type === 'RESOLVE_PROFILE_AVATAR' && ev.data.reqId) {
      const { reqId, username, fallbackUrl, isCover } = ev.data;
      (async () => {
        try {
          const result = CURRENT_PLATFORM === 'instagram'
            ? resolveInstagramProfileAvatarHd({ username, fallbackUrl })
            : await resolveFacebookProfileMediaHd({ fallbackUrl, isCover: Boolean(isCover) });
          window.postMessage({ source: MSG_SRC_MAIN, type: 'PROFILE_AVATAR_RESOLVED', reqId, result }, '*');
        } catch {
          window.postMessage({ source: MSG_SRC_MAIN, type: 'PROFILE_AVATAR_RESOLVED', reqId, result: null }, '*');
        }
      })();
    }
  });

  function extractRelayMediaAsset(src, rec) {
    if (!rec) return null;
    // Prefer HD video_versions if media is video (media_type === 2 or video_versions non-empty)
    const vvRefs = rec.video_versions?.__refs || [];
    let bestVideo = null;
    for (const ref of vvRefs) {
      const v = src.get(ref);
      if (v && typeof v.url === 'string' && /^https?:\/\//i.test(v.url)) {
        const score = (Number(v.width) || 0) * (Number(v.height) || 0);
        if (!bestVideo || score > bestVideo.score) {
          bestVideo = { url: v.url, score };
        }
      }
    }
    if (bestVideo) {
      return {
        kind: 'video',
        url: bestVideo.url,
        id: String(rec.pk || rec.code || rec.id || Date.now()),
      };
    }

    // Otherwise highest-resolution image_versions2 candidate
    const iv = rec.image_versions2?.__ref ? src.get(rec.image_versions2.__ref) : null;
    const candRefs = iv?.candidates?.__refs || [];
    let bestImg = null;
    for (const ref of candRefs) {
      const c = src.get(ref);
      if (c && typeof c.url === 'string' && /^https?:\/\//i.test(c.url)) {
        const score = (Number(c.width) || 0) * (Number(c.height) || 0);
        if (!bestImg || score > bestImg.score) {
          bestImg = { url: c.url, score };
        }
      }
    }
    if (bestImg) {
      return {
        kind: 'image',
        url: bestImg.url,
        id: String(rec.pk || rec.code || rec.id || Date.now()),
      };
    }
    return null;
  }

  function extractFilenameToken(url) {
    if (!url || typeof url !== 'string') return '';
    try {
      const p = new URL(url).pathname;
      const seg = p.split('/').pop() || '';
      return seg.split('?')[0];
    } catch {
      return '';
    }
  }

  function resolveInstagramRelayMedia({ pk = '', shortcode = '', imgSrc = '', isVideoHint = false } = {}) {
    const store = igRelayStore || findRelayEnvironment()?.getStore?.();
    const src = store?.getSource?.();
    const ids = src?.getRecordIDs?.();
    if (!src || !ids?.length) return null;

    const imgToken = extractFilenameToken(imgSrc);
    let exactMatch = null;
    let imgMatch = null;

    for (const id of ids) {
      const rec = src.get(id);
      if (!rec || rec.__typename !== 'XDTMediaDict') continue;

      const recPk = String(rec.pk || '');
      const recId = String(rec.id || '');
      const recCode = String(rec.code || '');

      // 1. Direct match by pk (Stories / Reels / Posts) or shortcode (/p/<code>/ or /reel/<code>/)
      if ((pk && (recPk === pk || recId.startsWith(`${pk}_`))) || (shortcode && recCode === shortcode)) {
        // If carousel (carousel_media) AND we have an imgToken from the active slide, pick that exact slide!
        const cmRefs = rec.carousel_media?.__refs || [];
        if (cmRefs.length && imgToken) {
          for (const cRef of cmRefs) {
            const slide = src.get(cRef);
            const iv = slide?.image_versions2?.__ref ? src.get(slide.image_versions2.__ref) : null;
            const cands = iv?.candidates?.__refs || [];
            if (cands.some((cr) => extractFilenameToken(src.get(cr)?.url) === imgToken)) {
              const slideAsset = extractRelayMediaAsset(src, slide);
              if (slideAsset) return slideAsset;
            }
          }
        }
        const asset = extractRelayMediaAsset(src, rec);
        if (asset) {
          exactMatch = asset;
          break;
        }
      }

      // 2. Match any XDTMediaDict / Carousel item whose image candidate matches the visible <img> filename token
      if (!imgMatch && imgToken) {
        const iv = rec.image_versions2?.__ref ? src.get(rec.image_versions2.__ref) : null;
        const cands = iv?.candidates?.__refs || [];
        if (cands.some((cr) => extractFilenameToken(src.get(cr)?.url) === imgToken)) {
          const asset = extractRelayMediaAsset(src, rec);
          if (asset && (!isVideoHint || asset.kind === 'video')) {
            imgMatch = asset;
          }
        }
      }
    }

    return exactMatch || imgMatch || null;
  }

  // Resolve ALL slides of an Instagram multi-slide Carousel from Relay Store
  function resolveInstagramCarouselSlides({ shortcode = '', imgSrc = '' } = {}) {
    const store = igRelayStore || findRelayEnvironment()?.getStore?.();
    const src = store?.getSource?.();
    const ids = src?.getRecordIDs?.();
    if (!src || !ids?.length) return [];

    const imgToken = extractFilenameToken(imgSrc);
    let targetRec = null;

    for (const id of ids) {
      const rec = src.get(id);
      if (!rec || rec.__typename !== 'XDTMediaDict') continue;
      const cmRefs = rec.carousel_media?.__refs || [];
      if (cmRefs.length < 2) continue;

      if (shortcode && String(rec.code || '') === shortcode) {
        targetRec = rec;
        break;
      }
      if (!targetRec && imgToken) {
        const matched = cmRefs.some((cRef) => {
          const slide = src.get(cRef);
          const iv = slide?.image_versions2?.__ref ? src.get(slide.image_versions2.__ref) : null;
          return (iv?.candidates?.__refs || []).some((cr) => extractFilenameToken(src.get(cr)?.url) === imgToken);
        });
        if (matched) {
          targetRec = rec;
          break;
        }
      }
    }
    if (!targetRec) return [];

    const out = [];
    const seen = new Set();
    for (const cRef of targetRec.carousel_media.__refs) {
      const slide = src.get(cRef);
      const asset = extractRelayMediaAsset(src, slide);
      if (asset?.url && !seen.has(asset.url)) {
        seen.add(asset.url);
        out.push({ kind: asset.kind, url: asset.url });
      }
    }
    return out;
  }

  // Resolve ALL high-res images of a Facebook multi-photo post by walking React Fiber upward from the hovered <img>
  function resolveFacebookPostAlbum({ imgSrc = '' } = {}) {
    const targetImg = imgSrc
      ? Array.from(document.querySelectorAll('img[src*="scontent"]')).find(
          (i) => (i.currentSrc || i.src) === imgSrc
        )
      : null;
    const urls = [];
    const pushUrl = (u) => {
      if (typeof u === 'string' && /^https?:\/\/.*(scontent|fbcdn\.net)/i.test(u) && !urls.includes(u)) {
        urls.push(u);
      }
    };

    if (targetImg) {
      const fk = Object.getOwnPropertyNames(targetImg).find((k) => k.startsWith('__reactFiber$'));
      if (fk) {
        let f = targetImg[fk];
        for (let hop = 0; hop < 45 && f; hop++, f = f.return) {
          const p = f.memoizedProps;
          if (!p || typeof p !== 'object') continue;
          const nodes =
            p.subattachments?.nodes ||
            p.all_subattachments?.nodes ||
            p.attachment?.all_subattachments?.nodes ||
            p.attachment?.subattachments?.nodes ||
            p.attachments?.[0]?.styles?.attachment?.all_subattachments?.nodes ||
            null;
          if (Array.isArray(nodes) && nodes.length >= 2) {
            for (const n of nodes) {
              const m = n?.media || n;
              pushUrl(
                m?.viewer_image?.uri ||
                m?.photo_image?.uri ||
                m?.image?.uri ||
                m?.imageLow?.uri
              );
            }
            if (urls.length >= 2) break;
          }
        }
      }

      // DOM fallback: collect all post photo <img> inside the same [role="article"]
      if (urls.length < 2) {
        const article = targetImg.closest('[role="article"], [role="dialog"]');
        if (article) {
          const imgs = article.querySelectorAll('a[href*="/photo"] img[src*="scontent"], a[href*="fbid="] img[src*="scontent"]');
          for (const im of imgs) {
            const r = im.getBoundingClientRect();
            if (r.width >= 90 && r.height >= 90) pushUrl(im.currentSrc || im.src);
          }
        }
      }
    }

    return urls.map((url) => ({ kind: 'image', url }));
  }

  // Resolve full-HD Instagram Profile Avatar from Relay Store (XDTUserDict)
  function resolveInstagramProfileAvatarHd({ username = '', fallbackUrl = '' } = {}) {
    const store = igRelayStore || findRelayEnvironment()?.getStore?.();
    const src = store?.getSource?.();
    const ids = src?.getRecordIDs?.();
    const cleanUser = String(username || '').replace(/^@/, '').toLowerCase();

    if (src && ids?.length) {
      for (const id of ids) {
        const rec = src.get(id);
        if (!rec) continue;
        const uname = String(rec.username || '').toLowerCase();
        if (cleanUser && uname !== cleanUser) continue;
        if (!cleanUser && rec.__typename !== 'XDTUserDict') continue;

        let bestUrl = '';
        let bestArea = 0;
        const hdInfo = rec.hd_profile_pic_url_info?.__ref
          ? src.get(rec.hd_profile_pic_url_info.__ref)
          : rec.hd_profile_pic_url_info;
        if (hdInfo?.url && /^https?:\/\//i.test(hdInfo.url)) {
          bestUrl = hdInfo.url;
          bestArea = (Number(hdInfo.width) || 1080) * (Number(hdInfo.height) || 1080);
        }
        const hdVers = rec.hd_profile_pic_versions?.__refs || [];
        for (const vRef of hdVers) {
          const v = src.get(vRef);
          if (v?.url && /^https?:\/\//i.test(v.url)) {
            const area = (Number(v.width) || 0) * (Number(v.height) || 0);
            if (area >= bestArea) {
              bestArea = area;
              bestUrl = v.url;
            }
          }
        }
        if (!bestUrl && typeof rec.profile_pic_url === 'string' && /^https?:\/\//i.test(rec.profile_pic_url)) {
          bestUrl = rec.profile_pic_url;
        }
        if (bestUrl) {
          return { url: bestUrl, author: rec.username || rec.full_name || username };
        }
      }
    }
    return fallbackUrl ? { url: fallbackUrl, author: username } : null;
  }

  function scoreFbImageUrlRes(u) {
    if (typeof u !== 'string' || !u) return 0;
    // Parse explicit target size ctp=s1525x1496 / p480x480 or stp=..._s1080x1080 / p960x960
    const mCtp = /[?&]ctp=[sp](\d+)x(\d+)/i.exec(u);
    if (mCtp) return Number(mCtp[1]) * Number(mCtp[2]);
    const mStp = /[?&]stp=[^&]*?_[sp](\d+)x(\d+)/i.exec(u);
    if (mStp) return Number(mStp[1]) * Number(mStp[2]);
    // Crop box without scale (e.g. stp=c717.401.555.556a_dst-jpg_tt6) -> score by crop dimensions
    const mCrop = /[?&]stp=[^&]*?c\d+\.\d+\.(\d+)\.(\d+)a/i.exec(u);
    if (mCrop) return Number(mCrop[1]) * Number(mCrop[2]);
    // Full original unscaled URL (no sWxH / pWxH downscale parameter)
    if (!/[?&](?:ctp|stp)=[^&]*[sp]\d+x\d+/i.test(u)) return 1e9;
    return 1;
  }

  // Resolve TRUE full-resolution Facebook Profile Avatar / Cover (even on locked/guarded profiles!)
  // Live-verified: calling Facebook's own ProfileCometHeaderQuery at scale=12 via CometRelayEnvironment
  // upgrades 200x196 avatar -> 1525x1496..2016x2016 original, and cover -> 3366x1246 ultra-HD!
  async function resolveFacebookProfileMediaHd({ fallbackUrl = '', isCover = false } = {}) {
    const token = extractFilenameToken(fallbackUrl);
    let bestUrl = '';
    let bestScore = scoreFbImageUrlRes(fallbackUrl);
    let authorName = '';

    const consider = (u, allowDifferentToken = false) => {
      if (typeof u !== 'string' || !/^https?:\/\/.*(scontent|fbcdn\.net)/i.test(u)) return;
      if (!allowDifferentToken && token && extractFilenameToken(u) !== token) return;
      const sc = scoreFbImageUrlRes(u);
      if (sc > bestScore) {
        bestScore = sc;
        bestUrl = u;
      }
    };

    // Tier 1: Relay Store -> locate exact current profile userID -> execute ProfileCometHeaderQuery at scale=12
    try {
      const env = findRelayEnvironment();
      const src = env?.getStore?.()?.getSource?.();
      const ids = src?.getRecordIDs?.() || [];
      let profileUid = '';

      // 1a. Direct numeric UID from URL (/profile.php?id=1023524214)
      const urlUid = new URLSearchParams(location.search).get('id') || '';
      if (/^\d{4,}$/.test(urlUid) && src?.get(urlUid)) {
        profileUid = urlUid;
      }

      if (src && ids.length) {
        // 1b. Exact match via client:<uid>:profile_picture(...) matching hovered avatar token
        if (!profileUid && !isCover && token) {
          for (const id of ids) {
            const m = /^client:(\d+):profile_picture/.exec(id);
            if (!m) continue;
            const rec = src.get(id);
            if (rec?.uri && extractFilenameToken(rec.uri) === token) {
              profileUid = m[1];
              consider(rec.uri);
              break;
            }
          }
        }
        // 1c. Match current vanity slug (/tunlmaoichdi) against User/Page record in Relay Store
        const slug = location.pathname.replace(/^\/|\/.*$/g, '').toLowerCase();
        if (!profileUid && slug && slug !== 'profile.php') {
          for (const id of ids) {
            if (!/^\d{4,}$/.test(id)) continue;
            const rec = src.get(id);
            if (!rec || (rec.__typename !== 'User' && rec.__typename !== 'Page')) continue;
            const uSlug = String(rec.username_for_profile || '').toLowerCase();
            const uUrl = String(rec.url || '').toLowerCase();
            if (uSlug === slug || uUrl.endsWith('/' + slug)) {
              profileUid = id;
              break;
            }
          }
        }
        // 1d. Fallback: most recent User/Page record with profile_header_renderer(...)
        if (!profileUid) {
          for (let i = ids.length - 1; i >= 0; i--) {
            const id = ids[i];
            if (!/^\d{4,}$/.test(id)) continue;
            const rec = src.get(id);
            if (!rec || (rec.__typename !== 'User' && rec.__typename !== 'Page')) continue;
            if (Object.keys(rec).some((k) => k.startsWith('profile_header_renderer('))) {
              profileUid = id;
              break;
            }
          }
        }
        if (profileUid) {
          const uRec = src.get(profileUid);
          if (uRec?.name) authorName = String(uRec.name);
          // Also check already-cached full-res comet_media_viewer image on profile_photo (uncropped original!)
          if (!isCover && uRec?.profile_photo?.__ref) {
            const pRec = src.get(uRec.profile_photo.__ref);
            if (pRec) {
              for (const k of Object.keys(pRec)) {
                if (k.startsWith('image(') && pRec[k]?.__ref) {
                  const im = src.get(pRec[k].__ref);
                  if (im?.uri && Number(im.width) >= 480) {
                    const area = (Number(im.width) || 0) * (Number(im.height) || 0);
                    if (area > bestScore) {
                      bestScore = area;
                      bestUrl = im.uri;
                    }
                  }
                }
              }
            }
          }
        }
      }

      // Query ProfileCometHeaderQuery at high scale (12, fallback 8) using the page's live Relay network
      if (profileUid && env?.getNetwork && typeof window.require === 'function') {
        let queryMod = null;
        try { queryMod = window.require('ProfileCometHeaderQuery.graphql'); } catch {}
        const net = env.getNetwork();
        if (queryMod?.params && typeof net?.execute === 'function') {
          for (const scale of [12, 8]) {
            const chunks = await new Promise((resolve) => {
              const out = [];
              let settled = false;
              const done = () => {
                if (!settled) {
                  settled = true;
                  clearTimeout(timer);
                  resolve(out);
                }
              };
              const timer = setTimeout(done, 4500);
              try {
                net
                  .execute(
                    queryMod.params,
                    { scale, userID: profileUid, shouldUseFXIMProfilePicEditor: false },
                    {}
                  )
                  .subscribe({
                    next: (d) => out.push(d),
                    complete: done,
                    error: done,
                  });
              } catch {
                done();
              }
            });
            const jsonStr = JSON.stringify(chunks);
            for (const m of jsonStr.matchAll(/"uri":"(https:[^"]+scontent[^"]+)"/g)) {
              consider(m[1].replace(/\\\//g, '/').replace(/\\u0025/g, '%').replace(/\\u0026/g, '&'));
            }
            if (bestUrl && bestScore >= 400 * 400) break;
          }
        }
      }
    } catch {}

    // Tier 2: React Fiber fallback (for pages/groups where ProfileCometHeaderQuery is unavailable)
    if (!bestUrl) {
      const candidates = isCover
        ? Array.from(document.querySelectorAll('img[src*="scontent"]'))
        : Array.from(document.querySelectorAll('svg image, img[src*="scontent"]'));

      let targetEl = null;
      for (const el of candidates) {
        const u = el.tagName === 'IMG'
          ? (el.currentSrc || el.src || '')
          : (el.getAttribute('xlink:href') || el.getAttribute('href') || '');
        if (u && (u === fallbackUrl || (token && extractFilenameToken(u) === token))) {
          targetEl = el;
          break;
        }
      }

      if (targetEl) {
        const fk = Object.getOwnPropertyNames(targetEl).find((k) => k.startsWith('__reactFiber$'));
        if (fk) {
          let f = targetEl[fk];
          for (let hop = 0; hop < 40 && f; hop++, f = f.return) {
            const p = f.memoizedProps;
            if (!p || typeof p !== 'object') continue;
            const tryUrls = isCover
              ? [
                  p.coverPhoto?.photo?.image?.uri,
                  p.coverPhoto?.photo?.viewer_image?.uri,
                  p.photo?.image?.uri,
                  p.image?.uri,
                ]
              : [
                  p.profilePicLarge?.uri,
                  p.profilePicture?.uri,
                  p.profile_picture?.uri,
                  p.user?.profilePicLarge?.uri,
                  p.user?.profile_picture?.uri,
                  p.photo?.image?.uri,
                  p.uri,
                ];
            for (const u of tryUrls) consider(u);
          }
        }
      }
    }

    const finalUrl = bestUrl || fallbackUrl;
    return finalUrl ? { url: finalUrl, author: authorName } : null;
  }

  // Boot
  tryConnectReStore();
  if (CURRENT_PLATFORM === 'instagram') tryConnectInstagramRelay();
  startObserver();
})();
