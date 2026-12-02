import {
  avatarColorForKey,
  buildMessengerThreadUrl,
  extFromMime,
  formatBytes,
  formatDuration,
  formatMessengerPath,
  formatRelativeTime,
  formatTimestamp,
  initialsForName,
  isSystemNoticeText,
  isValidHttpUrl,
} from '../shared/constants.js';
import {
  getMediaBlob,
  getSettings,
  getStats,
  getThreadTimeline,
  queryMessages,
} from '../shared/db.js';
import { createIcon } from './icons.js';

const state = {
  threadFilter: 'all', // 'all' | 'unsent' | 'edited' | 'instagram'
  threadSearch: '',
  activeThreadKey: '',
  onlyUnsentInChat: false,
  chatSearch: '',
  rightOpen: true,
  rightView: 'main', // 'main' | 'media' | 'unsent' | 'info' | 'storage'
  mediaTab: 'media', // 'media' | 'files' | 'links'
  mediaSubFilter: 'all', // 'all' | 'image' | 'video'
  highlightMsgId: '',
  threads: [],
  currentTimeline: null,
  currentGallery: [],
  unsentRowEls: [],
  unsentCursor: -1,
  settings: null,
  stats: null,
  lightboxItems: [], // { blob, url, thumbUrl, mimeType, filename, isVideo }
  lightboxIdx: 0,
};

const activeObjectUrls = new Set();

function revokeAllUrls() {
  for (const u of activeObjectUrls) {
    try { URL.revokeObjectURL(u); } catch {}
  }
  activeObjectUrls.clear();
}

function makeObjectUrl(blob) {
  const u = URL.createObjectURL(blob);
  activeObjectUrls.add(u);
  return u;
}

function sendBg(msg) {
  return new Promise((resolve) => {
    chrome.runtime.sendMessage(msg, (resp) => resolve(resp?.ok ? resp.data : null));
  });
}

function downloadBlob(blob, filename, mimeType) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename || `metakit_saved_${Date.now()}.${extFromMime(mimeType || blob.type)}`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 5000);
}

function applyTheme(theme) {
  if (theme === 'dark' || theme === 'light') {
    document.documentElement.setAttribute('data-theme', theme);
  } else {
    document.documentElement.removeAttribute('data-theme');
  }
  const isDark =
    theme === 'dark' ||
    (theme !== 'light' && !window.matchMedia('(prefers-color-scheme: light)').matches);
  btnTheme.replaceChildren(createIcon(isDark ? 'sun' : 'moon', 18));
  btnTheme.setAttribute('data-tip', isDark ? 'Chuyển sang chế độ Sáng' : 'Chuyển sang chế độ Tối');
}

function makeAvatar(name, avatarUrl, key, { isE2ee = false, platform = 'facebook', size = 56 } = {}) {
  const wrap = document.createElement('div');
  wrap.className = 'fb-avatar-wrap';

  const makeFallback = () => {
    const div = document.createElement('div');
    div.className = 'fb-avatar';
    div.style.width = `${size}px`;
    div.style.height = `${size}px`;
    div.style.fontSize = `${Math.round(size * 0.36)}px`;
    div.style.background = avatarColorForKey(key);
    div.textContent = initialsForName(name);
    return div;
  };

  if (isValidHttpUrl(avatarUrl)) {
    const img = document.createElement('img');
    img.className = 'fb-avatar';
    img.style.width = `${size}px`;
    img.style.height = `${size}px`;
    img.src = avatarUrl;
    img.alt = name;
    img.onerror = () => img.replaceWith(makeFallback());
    wrap.appendChild(img);
  } else {
    wrap.appendChild(makeFallback());
  }

  if (size >= 36) {
    if (platform === 'instagram') {
      const dot = document.createElement('span');
      dot.className = 'fb-e2ee-dot ig-dot';
      dot.title = 'Instagram Direct';
      dot.appendChild(createIcon('instagram', 10));
      wrap.appendChild(dot);
    } else if (isE2ee) {
      const dot = document.createElement('span');
      dot.className = 'fb-e2ee-dot';
      dot.title = 'Mã hóa đầu cuối (E2EE)';
      dot.appendChild(createIcon('lock', 10));
      wrap.appendChild(dot);
    }
  }

  return wrap;
}

// --- Static icon mounting ---
const btnFetchNow = document.getElementById('btnFetchNow');
const btnTheme = document.getElementById('btnTheme');
const btnSettings = document.getElementById('btnSettings');
const btnOnlyUnsent = document.getElementById('btnOnlyUnsent');
const unsentJumper = document.getElementById('unsentJumper');
const unsentJumperText = document.getElementById('unsentJumperText');
const btnPrevUnsent = document.getElementById('btnPrevUnsent');
const btnNextUnsent = document.getElementById('btnNextUnsent');
const btnOpenMessenger = document.getElementById('btnOpenMessenger');
const btnToggleRight = document.getElementById('btnToggleRight');
const btnScrollBottom = document.getElementById('btnScrollBottom');
const btnCloseChatSearch = document.getElementById('btnCloseChatSearch');
const btnCloseSettings = document.getElementById('btnCloseSettings');

const threadSearch = document.getElementById('threadSearch');
const threadList = document.getElementById('threadList');
const sidebarStats = document.getElementById('sidebarStats');
const chatHeaderLeft = document.getElementById('chatHeaderLeft');
const chatSearchBar = document.getElementById('chatSearchBar');
const chatSearchInput = document.getElementById('chatSearchInput');
const chatTimeline = document.getElementById('chatTimeline');
const rightPanel = document.getElementById('rightPanel');
const settingsModal = document.getElementById('settingsModal');

const lightbox = document.getElementById('lightbox');
const lbAmbient = document.getElementById('lbAmbient');
const lbStage = document.getElementById('lbStage');
const lbContent = document.getElementById('lbContent');
const lbDownload = document.getElementById('lbDownload');
const lbClose = document.getElementById('lbClose');
const lbPrev = document.getElementById('lbPrev');
const lbNext = document.getElementById('lbNext');
const lbFilmstrip = document.getElementById('lbFilmstrip');

btnFetchNow.appendChild(createIcon('refresh', 18));
btnSettings.appendChild(createIcon('settings', 18));
document.getElementById('leftSearchIcon').appendChild(createIcon('search', 16));
document.getElementById('chatSearchIcon').appendChild(createIcon('search', 16));
btnPrevUnsent.appendChild(createIcon('chevronUp', 15));
btnNextUnsent.appendChild(createIcon('chevronDown', 15));
btnOpenMessenger.appendChild(createIcon('external', 18));
btnToggleRight.appendChild(createIcon('info', 20));
btnScrollBottom.appendChild(createIcon('arrowDown', 18));
btnCloseChatSearch.appendChild(createIcon('close', 16));
btnCloseSettings.appendChild(createIcon('close', 16));
lbDownload.appendChild(createIcon('download', 19));
lbClose.appendChild(createIcon('close', 20));
lbPrev.appendChild(createIcon('chevronLeft', 22));
lbNext.appendChild(createIcon('chevronRight', 22));

// Parse #thread=...&msg=... deep-link
function readHash() {
  const hash = (location.hash || '').replace(/^#/, '');
  if (!hash) return;
  const params = new URLSearchParams(hash);
  if (params.get('thread')) state.activeThreadKey = params.get('thread');
  if (params.get('msg')) state.highlightMsgId = params.get('msg');
}

// --- Left Panel: Thread List (56px avatars matching facebook.com/messages/t) ---
function renderThreadList() {
  threadList.textContent = '';
  const q = state.threadSearch.trim().toLowerCase();

  const visible = state.threads.filter((t) => {
    if (state.threadFilter === 'unsent' && !t.unsent) return false;
    if (state.threadFilter === 'edited' && !t.edited) return false;
    if (state.threadFilter === 'instagram' && t.platform !== 'instagram') return false;
    if (q) {
      const hay = `${t.name} ${t.lastMessagePreview} ${t.threadKey}`.toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });

  if (!visible.length) {
    const empty = document.createElement('div');
    empty.className = 'fb-empty';
    empty.appendChild(createIcon('search', 26));
    const t = document.createElement('div');
    t.className = 'fb-empty-title';
    t.textContent = 'Không tìm thấy đoạn chat';
    const s = document.createElement('div');
    s.className = 'fb-empty-sub';
    s.textContent = 'Mở Facebook, Messenger hoặc Instagram rồi bấm nút Fetch phía trên.';
    empty.append(t, s);
    threadList.appendChild(empty);
    return;
  }

  for (const t of visible) {
    const row = document.createElement('div');
    row.className = `thread-row ${state.activeThreadKey === t.threadKey ? 'active' : ''} ${t.unsent > 0 ? 'has-unsent' : ''}`;

    row.appendChild(makeAvatar(t.name, t.avatarUrl, t.threadKey, {
      isE2ee: t.transportKey === 'WhatsApp',
      platform: t.platform || 'facebook',
      size: 56,
    }));

    const info = document.createElement('div');
    info.className = 'thread-info';

    const name = document.createElement('div');
    name.className = 'thread-name';
    name.textContent = t.name;

    const sub = document.createElement('div');
    sub.className = 'thread-sub';

    const snip = document.createElement('span');
    snip.className = `thread-snippet ${t.lastMessageUnsent ? 'unsent-snip' : ''}`;
    const prefix = t.lastMessageOutgoing
      ? 'Bạn: '
      : (t.lastSenderFirstName && t.lastSenderFirstName !== t.name.split(' ')[0] ? `${t.lastSenderFirstName}: ` : '');
    snip.textContent = `${prefix}${t.lastMessagePreview || `${t.count} tin đã lưu`}`;

    const dot = document.createElement('span');
    dot.className = 'thread-dot-sep';
    dot.textContent = '·';

    const rel = document.createElement('span');
    rel.className = 'thread-time';
    rel.textContent = formatRelativeTime(t.latestMs);

    sub.append(snip, dot, rel);
    info.append(name, sub);
    row.appendChild(info);

    if (t.unsent > 0) {
      const badge = document.createElement('span');
      badge.className = 'thread-badge';
      badge.title = `${t.unsent} tin nhắn đã thu hồi`;
      badge.textContent = String(t.unsent);
      row.appendChild(badge);
    }

    row.addEventListener('click', () => {
      if (state.activeThreadKey === t.threadKey) return;
      state.activeThreadKey = t.threadKey;
      state.onlyUnsentInChat = false;
      state.chatSearch = '';
      state.rightView = 'main';
      chatSearchInput.value = '';
      chatSearchBar.classList.remove('open');
      btnOnlyUnsent.classList.remove('active');
      renderThreadList();
      loadActiveThread();
    });

    threadList.appendChild(row);
  }
}

// --- Fullscreen Lightbox (Ambient Blur + Bottom Filmstrip matching facebook.com/messenger_media) ---
function openLightbox(items, startIdx = 0) {
  if (!items.length) return;
  state.lightboxItems = items;
  state.lightboxIdx = Math.max(0, Math.min(startIdx, items.length - 1));
  renderLightboxFilmstrip();
  renderLightboxFrame();
  lightbox.classList.add('open');
}

function renderLightboxFilmstrip() {
  lbFilmstrip.textContent = '';
  if (state.lightboxItems.length <= 1) {
    lbFilmstrip.style.display = 'none';
    return;
  }
  lbFilmstrip.style.display = 'flex';
  state.lightboxItems.forEach((item, idx) => {
    const btn = document.createElement('button');
    btn.className = `lb-thumb ${idx === state.lightboxIdx ? 'active' : ''}`;
    btn.dataset.idx = String(idx);
    btn.title = item.filename || `Media ${idx + 1}`;
    if (item.isVideo && !item.thumbUrl) {
      const v = document.createElement('video');
      v.src = item.url;
      v.muted = true;
      btn.appendChild(v);
    } else {
      const img = document.createElement('img');
      img.src = item.thumbUrl || item.url;
      img.alt = '';
      btn.appendChild(img);
    }
    btn.addEventListener('click', () => {
      state.lightboxIdx = idx;
      renderLightboxFrame();
    });
    lbFilmstrip.appendChild(btn);
  });
}

function renderLightboxFrame() {
  const cur = state.lightboxItems[state.lightboxIdx];
  if (!cur) return;

  const ambientSrc = cur.thumbUrl || (!cur.isVideo ? cur.url : '');
  lbAmbient.style.backgroundImage = ambientSrc ? `url("${ambientSrc}")` : 'none';

  lbContent.textContent = '';
  if (cur.isVideo) {
    const v = document.createElement('video');
    v.src = cur.url;
    v.controls = true;
    v.autoplay = true;
    lbContent.appendChild(v);
  } else {
    const img = document.createElement('img');
    img.src = cur.url;
    img.alt = cur.filename || '';
    lbContent.appendChild(img);
  }

  lbPrev.disabled = state.lightboxIdx <= 0;
  lbNext.disabled = state.lightboxIdx >= state.lightboxItems.length - 1;

  const thumbs = lbFilmstrip.querySelectorAll('.lb-thumb');
  thumbs.forEach((el, i) => {
    const active = i === state.lightboxIdx;
    el.classList.toggle('active', active);
    if (active) el.scrollIntoView({ inline: 'center', behavior: 'smooth', block: 'nearest' });
  });
}

function closeLightbox() {
  lightbox.classList.remove('open');
  const vid = lbContent.querySelector('video');
  if (vid) vid.pause();
}

lbPrev.addEventListener('click', () => {
  if (state.lightboxIdx > 0) {
    state.lightboxIdx--;
    renderLightboxFrame();
  }
});
lbNext.addEventListener('click', () => {
  if (state.lightboxIdx < state.lightboxItems.length - 1) {
    state.lightboxIdx++;
    renderLightboxFrame();
  }
});
lbClose.addEventListener('click', closeLightbox);
lbStage.addEventListener('click', (e) => {
  if (e.target === lbStage) closeLightbox();
});
lbDownload.addEventListener('click', () => {
  const cur = state.lightboxItems[state.lightboxIdx];
  if (cur?.blob) downloadBlob(cur.blob, cur.filename, cur.mimeType);
});
document.addEventListener('keydown', (e) => {
  if (!lightbox.classList.contains('open')) return;
  if (e.key === 'Escape') closeLightbox();
  else if (e.key === 'ArrowLeft' && state.lightboxIdx > 0) { state.lightboxIdx--; renderLightboxFrame(); }
  else if (e.key === 'ArrowRight' && state.lightboxIdx < state.lightboxItems.length - 1) { state.lightboxIdx++; renderLightboxFrame(); }
});

// --- Center Panel: Chronological Messenger / IG Conversation ---
function formatDividerDate(ms) {
  const d = new Date(ms);
  return d.toLocaleTimeString('vi-VN', { hour: '2-digit', minute: '2-digit' }) +
    ', ' + d.toLocaleDateString('vi-VN', { day: '2-digit', month: '2-digit', year: 'numeric' });
}

function formatMonthHeading(ms) {
  const d = new Date(ms || Date.now());
  const nowYear = new Date().getFullYear();
  const month = d.getMonth() + 1;
  return d.getFullYear() === nowYear ? `Tháng ${month}` : `Tháng ${month}, ${d.getFullYear()}`;
}

function hasRenderableAttachment(att) {
  if (!att) return false;
  if (att.category === 'xma') {
    return Boolean(att.blobKey || att.titleText || att.subtitleText || att.actionUrl);
  }
  return true;
}

async function buildMediaNode(att, galleryItems) {
  const cat = att.category || 'other';
  const rec = att.blobKey ? await getMediaBlob(att.blobKey) : null;
  const blob = rec?.blob || null;

  if (cat === 'xma') {
    const card = document.createElement('div');
    card.className = 'msg-xma-card';
    if (blob) {
      const u = makeObjectUrl(blob);
      const img = document.createElement('img');
      img.className = 't-img';
      img.style.width = '100%';
      img.src = u;
      card.appendChild(img);
    }
    const body = document.createElement('div');
    body.className = 'msg-xma-body';
    if (att.titleText) {
      const t = document.createElement('div');
      t.className = 'msg-xma-title';
      t.textContent = att.titleText;
      body.appendChild(t);
    }
    if (att.subtitleText) {
      const s = document.createElement('div');
      s.className = 'msg-file-sub';
      s.textContent = att.subtitleText;
      body.appendChild(s);
    }
    if (att.actionUrl) {
      const a = document.createElement('a');
      a.className = 'msg-xma-url';
      a.href = att.actionUrl;
      a.target = '_blank';
      a.rel = 'noopener noreferrer';
      a.textContent = att.actionUrl;
      body.appendChild(a);
    }
    card.appendChild(body);
    return card;
  }

  if (cat === 'file' || (!blob && cat !== 'image' && cat !== 'gif' && cat !== 'video' && cat !== 'sticker')) {
    const card = document.createElement('div');
    card.className = 'msg-file-card';
    const ic = document.createElement('div');
    ic.className = 'msg-file-icon';
    ic.appendChild(createIcon(cat === 'audio' ? 'audio' : 'file', 18));
    const meta = document.createElement('div');
    meta.className = 'msg-file-meta';
    const nm = document.createElement('div');
    nm.className = 'msg-file-name';
    nm.textContent = att.filename || 'Tệp đính kèm';
    const sub = document.createElement('div');
    sub.className = 'msg-file-sub';
    sub.textContent = blob
      ? `${formatBytes(blob.size)} · ${rec.mimeType || att.mimeType || 'file'}`
      : (att.blobStatus === 'skipped_large'
        ? `Vượt giới hạn tải tự động (${formatBytes(att.filesize)})`
        : 'Chưa có bản lưu nhị phân');
    meta.append(nm, sub);
    card.append(ic, meta);
    if (blob) {
      const dl = document.createElement('button');
      dl.className = 'fb-icon-btn sm';
      dl.title = 'Tải tệp xuống';
      dl.appendChild(createIcon('download', 15));
      dl.addEventListener('click', () => downloadBlob(blob, att.filename, rec.mimeType));
      card.appendChild(dl);
    }
    return card;
  }

  if (!blob) {
    const box = document.createElement('div');
    box.className = 'msg-file-card';
    const ic = document.createElement('div');
    ic.className = 'msg-file-icon';
    ic.appendChild(createIcon(cat === 'video' ? 'video' : 'image', 18));
    const meta = document.createElement('div');
    meta.className = 'msg-file-meta';
    const nm = document.createElement('div');
    nm.className = 'msg-file-name';
    nm.textContent = att.filename || cat.toUpperCase();
    const sub = document.createElement('div');
    sub.className = 'msg-file-sub';
    sub.textContent = att.filesize ? `Chưa có bản lưu (${formatBytes(att.filesize)})` : 'Chưa có bản lưu cục bộ';
    meta.append(nm, sub);
    box.append(ic, meta);
    return box;
  }

  const objUrl = makeObjectUrl(blob);
  const box = document.createElement('div');
  box.className = `msg-media-box ${cat === 'sticker' ? 'sticker-box' : ''}`;

  if (cat === 'sticker') {
    const img = document.createElement('img');
    img.className = 't-sticker';
    img.src = objUrl;
    img.alt = 'Sticker';
    box.appendChild(img);
  } else if (cat === 'image' || cat === 'gif') {
    const idx = galleryItems.length;
    galleryItems.push({
      attKey: att.attachmentKey,
      blob,
      url: objUrl,
      thumbUrl: objUrl,
      mimeType: rec.mimeType,
      filename: att.filename || 'image',
      isVideo: false,
    });
    const img = document.createElement('img');
    img.className = 't-img';
    img.src = objUrl;
    img.alt = att.filename || '';
    img.addEventListener('click', () => openLightbox(galleryItems, idx));
    box.appendChild(img);

    const dl = document.createElement('button');
    dl.className = 'fb-icon-btn sm msg-media-dl';
    dl.title = 'Tải xuống';
    dl.appendChild(createIcon('download', 14));
    dl.addEventListener('click', (e) => {
      e.stopPropagation();
      downloadBlob(blob, att.filename, rec.mimeType);
    });
    box.appendChild(dl);
  } else if (cat === 'video') {
    let posterUrl = '';
    if (att.previewBlobKey) {
      const prev = await getMediaBlob(att.previewBlobKey);
      if (prev?.blob) posterUrl = makeObjectUrl(prev.blob);
    }
    const idx = galleryItems.length;
    galleryItems.push({
      attKey: att.attachmentKey,
      blob,
      url: objUrl,
      thumbUrl: posterUrl,
      mimeType: rec.mimeType,
      filename: att.filename || 'video.mp4',
      isVideo: true,
    });
    const video = document.createElement('video');
    video.src = objUrl;
    video.controls = true;
    video.preload = 'metadata';
    if (posterUrl) video.poster = posterUrl;
    box.appendChild(video);

    const dl = document.createElement('button');
    dl.className = 'fb-icon-btn sm msg-media-dl';
    dl.title = `Tải video (${formatBytes(blob.size)})`;
    dl.appendChild(createIcon('download', 14));
    dl.addEventListener('click', (e) => {
      e.stopPropagation();
      downloadBlob(blob, att.filename || 'video.mp4', rec.mimeType);
    });
    box.appendChild(dl);
  } else if (cat === 'audio') {
    const audio = document.createElement('audio');
    audio.src = objUrl;
    audio.controls = true;
    box.appendChild(audio);
    const foot = document.createElement('div');
    foot.style.cssText = 'display:flex;align-items:center;justify-content:space-between;padding:0 10px 6px;font-size:11.5px;color:var(--fb-text-sec)';
    const lbl = document.createElement('span');
    lbl.textContent = `Tin nhắn thoại${att.playableDurationMs ? ` · ${formatDuration(att.playableDurationMs)}` : ''} · ${formatBytes(blob.size)}`;
    const dl = document.createElement('button');
    dl.className = 'fb-icon-btn ghost sm';
    dl.title = 'Tải audio';
    dl.appendChild(createIcon('download', 13));
    dl.addEventListener('click', () => downloadBlob(blob, att.filename || 'audio.mp4', rec.mimeType));
    foot.append(lbl, dl);
    box.appendChild(foot);
  }

  return box;
}

function jumpToUnsent(nextCursor) {
  if (!state.unsentRowEls.length) return;
  const n = state.unsentRowEls.length;
  state.unsentCursor = ((nextCursor % n) + n) % n;
  unsentJumperText.textContent = `${state.unsentCursor + 1}/${n}`;
  const el = state.unsentRowEls[state.unsentCursor];
  if (el) {
    el.classList.remove('highlighted');
    void el.offsetWidth;
    el.classList.add('highlighted');
    el.scrollIntoView({ behavior: 'smooth', block: 'center' });
  }
}

async function loadActiveThread() {
  revokeAllUrls();
  if (!state.activeThreadKey) {
    chatTimeline.textContent = '';
    const empty = document.createElement('div');
    empty.className = 'fb-empty';
    empty.appendChild(createIcon('vault', 34));
    const t = document.createElement('div');
    t.className = 'fb-empty-title';
    t.textContent = 'Chọn một đoạn chat để xem';
    const s = document.createElement('div');
    s.className = 'fb-empty-sub';
    s.textContent = 'Toàn bộ tin nhắn, media và tin đã thu hồi từ Facebook & Instagram sẽ hiển thị tại đây.';
    empty.append(t, s);
    chatTimeline.appendChild(empty);
    rightPanel.textContent = '';
    unsentJumper.style.display = 'none';
    btnOpenMessenger.style.display = 'none';
    return;
  }

  const timeline = await getThreadTimeline(state.activeThreadKey, {
    onlyUnsent: state.onlyUnsentInChat,
    search: state.chatSearch,
  });
  state.currentTimeline = timeline;
  const { thread, items } = timeline;
  const platform = thread.platform || 'facebook';
  const isE2ee = thread.transportKey === 'WhatsApp';
  const isGroup = thread.threadType === 2 || thread.threadType === 16 || (
    thread.name.length > 0 && items.some((x) => x.sender && !x.message.isOutgoing && x.sender.name && x.sender.name !== thread.name)
  );

  // Header
  chatHeaderLeft.textContent = '';
  chatHeaderLeft.appendChild(makeAvatar(thread.name, thread.avatarUrl, thread.threadKey, {
    isE2ee,
    platform,
    size: 40,
  }));
  const hInfo = document.createElement('div');
  hInfo.className = 'chat-header-info';
  const hName = document.createElement('div');
  hName.className = 'chat-header-name';
  hName.textContent = thread.name;
  const hSub = document.createElement('div');
  hSub.className = 'chat-header-sub';
  hSub.append(document.createTextNode(`${thread.totalCount} tin đã lưu · ${thread.totalUnsentCount} đã thu hồi`));
  if (platform === 'instagram') {
    const pill = document.createElement('span');
    pill.className = 'e2ee-pill';
    pill.style.color = '#E4405F';
    pill.append(createIcon('instagram', 11), document.createTextNode('Instagram'));
    hSub.appendChild(pill);
  } else if (isE2ee) {
    const pill = document.createElement('span');
    pill.className = 'e2ee-pill';
    pill.append(createIcon('lock', 11), document.createTextNode('Mã hóa đầu cuối'));
    hSub.appendChild(pill);
  }
  hInfo.append(hName, hSub);
  chatHeaderLeft.appendChild(hInfo);

  const threadUrl = buildMessengerThreadUrl(thread.threadKey, thread.transportKey, platform);
  btnOpenMessenger.style.display = 'inline-flex';
  const openLabel = platform === 'instagram' ? 'Mở trên Instagram' : 'Mở trên Messenger';
  btnOpenMessenger.setAttribute('data-tip', openLabel);
  btnOpenMessenger.setAttribute('aria-label', openLabel);
  btnOpenMessenger.onclick = () => chrome.tabs.create({ url: threadUrl });

  // Render chronological grouped bubbles
  chatTimeline.textContent = '';
  state.unsentRowEls = [];
  state.unsentCursor = -1;
  const galleryItems = [];
  let targetHighlightEl = null;

  if (!items.length) {
    const empty = document.createElement('div');
    empty.className = 'fb-empty';
    empty.appendChild(createIcon('undo', 28));
    const t = document.createElement('div');
    t.className = 'fb-empty-title';
    t.textContent = state.onlyUnsentInChat ? 'Chưa có tin thu hồi nào trong đoạn chat này' : 'Không có tin nhắn khớp bộ lọc';
    empty.appendChild(t);
    chatTimeline.appendChild(empty);
  }

  const GROUP_GAP_MS = 3 * 60_000;
  const DIVIDER_GAP_MS = 15 * 60_000;

  for (let i = 0; i < items.length; i++) {
    const { message, attachments, sender } = items[i];
    const prev = i > 0 ? items[i - 1].message : null;
    const next = i < items.length - 1 ? items[i + 1].message : null;

    const prevGap = prev ? Math.abs((message.timestampMs || 0) - (prev.timestampMs || 0)) : Infinity;
    const nextGap = next ? Math.abs((next.timestampMs || 0) - (message.timestampMs || 0)) : Infinity;

    if (!prev || prevGap > DIVIDER_GAP_MS) {
      const div = document.createElement('div');
      div.className = 'date-divider';
      div.textContent = formatDividerDate(message.timestampMs);
      chatTimeline.appendChild(div);
    }

    // Render Messenger E2EE encryption notices as centered system captions (not fake incoming bubbles!)
    if (!message.isUnsent && !attachments.length && isSystemNoticeText(message.text)) {
      const sys = document.createElement('div');
      sys.className = 'system-notice';
      sys.append(createIcon('lock', 12), document.createTextNode(message.text));
      chatTimeline.appendChild(sys);
      continue;
    }

    const sameAsPrev =
      prev &&
      prev.senderId === message.senderId &&
      prev.isOutgoing === message.isOutgoing &&
      prevGap <= GROUP_GAP_MS &&
      !prev.isUnsent &&
      !message.isUnsent;
    const sameAsNext =
      next &&
      next.senderId === message.senderId &&
      next.isOutgoing === message.isOutgoing &&
      nextGap <= GROUP_GAP_MS &&
      !next.isUnsent &&
      !message.isUnsent;

    let posClass = 'pos-single';
    if (!sameAsPrev && sameAsNext) posClass = 'pos-first';
    else if (sameAsPrev && sameAsNext) posClass = 'pos-mid';
    else if (sameAsPrev && !sameAsNext) posClass = 'pos-last';

    const row = document.createElement('div');
    row.className = `msg-row ${message.isOutgoing ? 'outgoing' : 'incoming'} ${posClass} ${!sameAsPrev ? 'group-start' : ''} ${message.isUnsent ? 'is-unsent' : ''}`;
    row.dataset.mid = message.messageId;

    if (message.isUnsent) state.unsentRowEls.push(row);
    if (state.highlightMsgId && state.highlightMsgId === message.messageId) {
      targetHighlightEl = row;
    }

    if (!message.isOutgoing) {
      const avSlot = document.createElement('div');
      avSlot.className = 'msg-avatar-slot';
      if (!sameAsNext) {
        const sName = sender?.name || thread.name;
        avSlot.appendChild(makeAvatar(sName, sender?.avatarUrl || '', message.senderId || thread.threadKey, { size: 28 }));
      }
      row.appendChild(avSlot);
    }

    const col = document.createElement('div');
    col.className = 'msg-col';

    if (!message.isOutgoing && !sameAsPrev && isGroup && sender?.name) {
      const sEl = document.createElement('div');
      sEl.className = 'msg-sender-name';
      sEl.textContent = sender.name;
      col.appendChild(sEl);
    }

    if (message.isUnsent) {
      const cap = document.createElement('div');
      cap.className = 'msg-unsent-caption';
      cap.appendChild(createIcon('undo', 12));
      const tsTxt = message.unsentTimestampMs
        ? `Đã thu hồi lúc ${formatTimestamp(message.unsentTimestampMs)}`
        : 'Đã thu hồi';
      cap.appendChild(document.createTextNode(tsTxt));
      col.appendChild(cap);
    }

    const line = document.createElement('div');
    line.className = 'msg-bubble-line';

    const wrap = document.createElement('div');
    wrap.className = 'msg-bubble-wrap';

    const visibleAtts = attachments.filter(hasRenderableAttachment);

    if (message.text) {
      const bub = document.createElement('div');
      bub.className = 'msg-bubble';
      bub.title = formatTimestamp(message.timestampMs);
      bub.textContent = message.text;
      wrap.appendChild(bub);
    } else if (!visibleAtts.length && message.isUnsent) {
      const bub = document.createElement('div');
      bub.className = 'msg-bubble empty-unsent';
      bub.textContent = 'Tin nhắn đã thu hồi trước khi cài extension';
      wrap.appendChild(bub);
    }

    if (visibleAtts.length) {
      const stack = document.createElement('div');
      stack.className = 'msg-media-stack';
      for (const att of visibleAtts) {
        stack.appendChild(await buildMediaNode(att, galleryItems));
      }
      wrap.appendChild(stack);
    }

    if (message.editHistory?.length) {
      const eh = document.createElement('div');
      eh.className = 'msg-edit-note';
      eh.textContent = 'Trước khi sửa: ' + message.editHistory.map((e) => `"${e.text}"`).join(' → ');
      wrap.appendChild(eh);
    }

    const hoverActs = document.createElement('div');
    hoverActs.className = 'msg-hover-actions';
    if (message.text) {
      const copyBtn = document.createElement('button');
      copyBtn.className = 'fb-icon-btn ghost sm';
      copyBtn.setAttribute('data-tip', 'Sao chép');
      copyBtn.setAttribute('aria-label', 'Sao chép');
      copyBtn.appendChild(createIcon('copy', 14));
      copyBtn.addEventListener('click', () => {
        navigator.clipboard?.writeText(message.text);
        copyBtn.replaceChildren(createIcon('check', 14));
        copyBtn.setAttribute('data-tip', 'Đã chép');
        setTimeout(() => {
          copyBtn.replaceChildren(createIcon('copy', 14));
          copyBtn.setAttribute('data-tip', 'Sao chép');
        }, 1400);
      });
      hoverActs.appendChild(copyBtn);
    }
    const delBtn = document.createElement('button');
    delBtn.className = 'fb-icon-btn ghost sm';
    delBtn.setAttribute('data-tip', 'Xóa bản lưu');
    delBtn.setAttribute('aria-label', 'Xóa bản lưu');
    delBtn.appendChild(createIcon('trash', 14));
    delBtn.addEventListener('click', async () => {
      await sendBg({ type: 'DELETE_MESSAGE', messageId: message.messageId });
      await refreshAll();
    });
    hoverActs.appendChild(delBtn);

    line.append(wrap, hoverActs);
    col.appendChild(line);
    row.appendChild(col);
    chatTimeline.appendChild(row);
  }

  state.currentGallery = galleryItems;

  if (state.unsentRowEls.length > 0) {
    unsentJumper.style.display = 'inline-flex';
    state.unsentCursor = state.unsentRowEls.length - 1;
    unsentJumperText.textContent = `${state.unsentCursor + 1}/${state.unsentRowEls.length}`;
  } else {
    unsentJumper.style.display = 'none';
  }

  await renderRightPanel();

  if (targetHighlightEl) {
    targetHighlightEl.classList.add('highlighted');
    targetHighlightEl.scrollIntoView({ behavior: 'smooth', block: 'center' });
    state.highlightMsgId = '';
  } else {
    chatTimeline.scrollTop = chatTimeline.scrollHeight;
  }
}

// --- Right Panel: Exact facebook.com/messages/t Info + Drill-down Sub-Panels ---
function makeSubHeader(title) {
  const head = document.createElement('div');
  head.className = 'right-subhead';
  const back = document.createElement('button');
  back.className = 'fb-icon-btn ghost sm';
  back.title = 'Quay lại';
  back.appendChild(createIcon('arrowLeft', 18));
  back.addEventListener('click', () => {
    state.rightView = 'main';
    renderRightPanel();
  });
  const t = document.createElement('div');
  t.className = 'right-subhead-title';
  t.textContent = title;
  head.append(back, t);
  return head;
}

async function renderRightPanel() {
  rightPanel.textContent = '';
  const timeline = state.currentTimeline;
  if (!timeline) return;

  const { thread, items, mediaAtts, fileAtts, linkAtts } = timeline;
  const platform = thread.platform || 'facebook';
  const isE2ee = thread.transportKey === 'WhatsApp';
  const unsentItems = items.filter((x) => x.message.isUnsent).reverse();
  const threadUrl = buildMessengerThreadUrl(thread.threadKey, thread.transportKey, platform);
  const threadPath = formatMessengerPath(thread.threadKey, thread.transportKey, platform);

  // --- View: Main Menu (matches Facebook's right sidebar) ---
  if (state.rightView === 'main') {
    const scroll = document.createElement('div');
    scroll.className = 'right-scroll';

    const prof = document.createElement('div');
    prof.className = 'right-profile';
    prof.appendChild(makeAvatar(thread.name, thread.avatarUrl, thread.threadKey, {
      isE2ee,
      platform,
      size: 80,
    }));

    const nm = document.createElement('div');
    nm.className = 'right-profile-name';
    nm.textContent = thread.name;

    const sub = document.createElement('div');
    sub.className = 'right-profile-sub';
    sub.textContent = platform === 'instagram'
      ? 'Đoạn chat Instagram Direct'
      : (isE2ee ? 'Được mã hóa đầu cuối' : 'Đoạn chat Messenger');
    prof.append(nm, sub);

    const qa = document.createElement('div');
    qa.className = 'right-quick-actions';

    const makeQuick = (iconName, label, onClick) => {
      const b = document.createElement('button');
      b.className = 'right-quick-item';
      const circle = document.createElement('span');
      circle.className = 'fb-icon-btn';
      circle.appendChild(createIcon(iconName, 18));
      const txt = document.createElement('span');
      txt.textContent = label;
      b.append(circle, txt);
      b.addEventListener('click', onClick);
      return b;
    };

    qa.append(
      makeQuick(platform === 'instagram' ? 'instagram' : 'messenger', platform === 'instagram' ? 'Mở trên IG' : 'Mở trên FB', () => {
        chrome.tabs.create({ url: threadUrl });
      }),
      makeQuick('search', 'Tìm kiếm', () => {
        chatSearchBar.classList.toggle('open');
        if (chatSearchBar.classList.contains('open')) chatSearchInput.focus();
      }),
      makeQuick('export', 'Xuất JSON', () => exportActiveThread(timeline))
    );
    prof.appendChild(qa);
    scroll.appendChild(prof);

    const makeMenuRow = (iconName, label, countText, onClick, accentColor = '') => {
      const btn = document.createElement('button');
      btn.className = 'right-menu-row';
      const left = document.createElement('span');
      left.className = 'right-menu-left';
      const ic = createIcon(iconName, 18);
      if (accentColor) ic.style.color = accentColor;
      left.append(ic, document.createTextNode(label));

      const right = document.createElement('span');
      right.style.cssText = 'display:inline-flex;align-items:center;gap:6px;flex-shrink:0';
      if (countText) {
        const c = document.createElement('span');
        c.className = 'right-menu-count';
        if (accentColor) c.style.color = accentColor;
        c.textContent = countText;
        right.appendChild(c);
      }
      right.appendChild(createIcon('chevronRight', 16));
      btn.append(left, right);
      btn.addEventListener('click', onClick);
      return btn;
    };

    scroll.appendChild(makeMenuRow(
      'undo',
      'Tin đã thu hồi',
      unsentItems.length ? String(unsentItems.length) : '0',
      () => { state.rightView = 'unsent'; renderRightPanel(); },
      unsentItems.length ? 'var(--fb-unsent-text)' : ''
    ));

    const totalShared = mediaAtts.length + fileAtts.length + linkAtts.length;
    scroll.appendChild(makeMenuRow(
      'image',
      'File phương tiện, file và liên kết',
      totalShared ? String(totalShared) : '',
      () => { state.rightView = 'media'; state.mediaTab = 'media'; state.mediaSubFilter = 'all'; renderRightPanel(); }
    ));

    scroll.appendChild(makeMenuRow(
      'info',
      'Thông tin & đường dẫn',
      '',
      () => { state.rightView = 'info'; renderRightPanel(); }
    ));

    scroll.appendChild(makeMenuRow(
      'broom',
      'Bộ nhớ cục bộ',
      formatBytes(state.stats?.totalBlobBytes || 0),
      () => { state.rightView = 'storage'; renderRightPanel(); }
    ));

    rightPanel.appendChild(scroll);
    return;
  }

  // --- View: Media / Files / Links Drill-down (matches Img 4) ---
  if (state.rightView === 'media') {
    rightPanel.appendChild(makeSubHeader('File phương tiện, file và liên kết'));

    const tabs = document.createElement('div');
    tabs.className = 'fb-underline-tabs';
    const tabDefs = [
      { id: 'media', label: 'File phương tiện' },
      { id: 'files', label: 'File' },
      { id: 'links', label: 'Liên kết' },
    ];
    for (const td of tabDefs) {
      const b = document.createElement('button');
      b.className = `fb-underline-tab ${state.mediaTab === td.id ? 'active' : ''}`;
      b.textContent = td.label;
      b.addEventListener('click', () => {
        state.mediaTab = td.id;
        renderRightPanel();
      });
      tabs.appendChild(b);
    }
    rightPanel.appendChild(tabs);

    const body = document.createElement('div');
    body.className = 'right-subbody';

    if (state.mediaTab === 'media') {
      // Sub-filter pills: Tất cả | Ảnh | Video
      const subPills = document.createElement('div');
      subPills.className = 'fb-pill-tabs';
      for (const sf of [
        { id: 'all', label: 'Tất cả' },
        { id: 'image', label: 'Ảnh' },
        { id: 'video', label: 'Video' },
      ]) {
        const p = document.createElement('button');
        p.className = `fb-pill-tab ${state.mediaSubFilter === sf.id ? 'active' : ''}`;
        p.style.cssText = 'padding:5px 11px;font-size:13.5px';
        p.textContent = sf.label;
        p.addEventListener('click', () => {
          state.mediaSubFilter = sf.id;
          renderRightPanel();
        });
        subPills.appendChild(p);
      }
      body.appendChild(subPills);

      const filtered = mediaAtts.filter(({ att }) => {
        if (state.mediaSubFilter === 'image') return att.category === 'image' || att.category === 'gif';
        if (state.mediaSubFilter === 'video') return att.category === 'video';
        return true;
      });

      if (!filtered.length) {
        const none = document.createElement('div');
        none.className = 'fb-empty';
        none.appendChild(createIcon('image', 26));
        const nt = document.createElement('div');
        nt.className = 'fb-empty-sub';
        nt.textContent = 'Chưa có ảnh hoặc video nào được lưu.';
        none.appendChild(nt);
        body.appendChild(none);
      } else {
        // Group by month (newest first, matching Facebook's "Tháng 12", "Tháng 11")
        const groups = new Map();
        const lbCollection = [];
        for (const entry of filtered) {
          const { att, message } = entry;
          const bKey = att.category === 'video' ? (att.previewBlobKey || att.blobKey) : att.blobKey;
          if (!bKey) continue;
          const rec = await getMediaBlob(bKey);
          if (!rec?.blob) continue;

          const heading = formatMonthHeading(message?.timestampMs || att.timestampMs);
          if (!groups.has(heading)) groups.set(heading, []);

          const thumbUrl = makeObjectUrl(rec.blob);
          const fullRec = (att.category === 'video' && att.blobKey && att.blobKey !== bKey)
            ? await getMediaBlob(att.blobKey)
            : rec;
          const fullBlob = fullRec?.blob || rec.blob;
          const fullUrl = fullBlob === rec.blob ? thumbUrl : makeObjectUrl(fullBlob);

          const lbIdx = lbCollection.length;
          lbCollection.push({
            blob: fullBlob,
            url: fullUrl,
            thumbUrl: att.category === 'video' && att.previewBlobKey ? thumbUrl : (att.category !== 'video' ? thumbUrl : ''),
            mimeType: fullRec?.mimeType || rec.mimeType,
            filename: att.filename || att.category,
            isVideo: att.category === 'video',
          });

          groups.get(heading).push({ att, thumbUrl, lbIdx });
        }

        for (const [heading, tiles] of groups) {
          const sec = document.createElement('div');
          const h = document.createElement('div');
          h.className = 'month-heading';
          h.textContent = heading;
          const grid = document.createElement('div');
          grid.className = 'media-grid-3';

          for (const item of tiles) {
            const tile = document.createElement('div');
            tile.className = 'media-tile';
            if (item.att.category === 'video' && !item.att.previewBlobKey) {
              const v = document.createElement('video');
              v.src = item.thumbUrl;
              v.muted = true;
              tile.appendChild(v);
            } else {
              const img = document.createElement('img');
              img.src = item.thumbUrl;
              img.alt = item.att.filename || '';
              tile.appendChild(img);
            }
            if (item.att.category === 'video') {
              const play = document.createElement('div');
              play.className = 'media-tile-play';
              play.appendChild(createIcon('play', 20));
              tile.appendChild(play);
            }
            tile.addEventListener('click', () => openLightbox(lbCollection, item.lbIdx));
            grid.appendChild(tile);
          }

          sec.append(h, grid);
          body.appendChild(sec);
        }
      }
    } else if (state.mediaTab === 'files') {
      if (!fileAtts.length) {
        const none = document.createElement('div');
        none.className = 'fb-empty';
        none.appendChild(createIcon('file', 26));
        const nt = document.createElement('div');
        nt.className = 'fb-empty-sub';
        nt.textContent = 'Chưa có tệp hoặc tin nhắn thoại nào.';
        none.appendChild(nt);
        body.appendChild(none);
      } else {
        const list = document.createElement('div');
        list.className = 'right-list';
        for (const { att } of fileAtts) {
          const btn = document.createElement('button');
          btn.className = 'right-list-item';
          const txt = document.createElement('div');
          txt.className = 'right-item-text';
          const title = document.createElement('div');
          title.className = 'right-item-title';
          title.textContent = att.filename || (att.category === 'audio' ? 'Tin nhắn thoại' : 'Tệp đính kèm');
          const meta = document.createElement('div');
          meta.className = 'right-item-sub';
          meta.textContent = att.filesize ? formatBytes(att.filesize) : (att.mimeType || 'File');
          txt.append(title, meta);
          btn.append(createIcon(att.category === 'audio' ? 'audio' : 'file', 18), txt, createIcon('download', 15));
          btn.addEventListener('click', async () => {
            if (!att.blobKey) return;
            const rec = await getMediaBlob(att.blobKey);
            if (rec?.blob) downloadBlob(rec.blob, att.filename, rec.mimeType);
          });
          list.appendChild(btn);
        }
        body.appendChild(list);
      }
    } else {
      if (!linkAtts.length) {
        const none = document.createElement('div');
        none.className = 'fb-empty';
        none.appendChild(createIcon('link', 26));
        const nt = document.createElement('div');
        nt.className = 'fb-empty-sub';
        nt.textContent = 'Chưa có liên kết nào được chia sẻ.';
        none.appendChild(nt);
        body.appendChild(none);
      } else {
        const list = document.createElement('div');
        list.className = 'right-list';
        for (const { att } of linkAtts) {
          const btn = document.createElement('button');
          btn.className = 'right-list-item';
          const txt = document.createElement('div');
          txt.className = 'right-item-text';
          const title = document.createElement('div');
          title.className = 'right-item-title';
          title.textContent = att.titleText || att.actionUrl;
          const meta = document.createElement('div');
          meta.className = 'right-item-sub';
          meta.textContent = att.actionUrl || att.subtitleText || '';
          txt.append(title, meta);
          btn.append(createIcon('link', 16), txt);
          btn.addEventListener('click', () => {
            if (att.actionUrl) window.open(att.actionUrl, '_blank', 'noopener,noreferrer');
          });
          list.appendChild(btn);
        }
        body.appendChild(list);
      }
    }

    rightPanel.appendChild(body);
    return;
  }

  // --- View: Unsent Messages Index ---
  if (state.rightView === 'unsent') {
    rightPanel.appendChild(makeSubHeader(`Tin đã thu hồi (${unsentItems.length})`));
    const body = document.createElement('div');
    body.className = 'right-subbody';

    if (!unsentItems.length) {
      const none = document.createElement('div');
      none.className = 'fb-empty';
      none.appendChild(createIcon('undo', 26));
      const nt = document.createElement('div');
      nt.className = 'fb-empty-sub';
      nt.textContent = 'Chưa có tin thu hồi nào trong đoạn chat này.';
      none.appendChild(nt);
      body.appendChild(none);
    } else {
      const list = document.createElement('div');
      list.className = 'right-list';
      for (const u of unsentItems) {
        const btn = document.createElement('button');
        btn.className = 'right-list-item';
        const txt = document.createElement('div');
        txt.className = 'right-item-text';
        const title = document.createElement('div');
        title.className = 'right-item-title';
        title.textContent = u.message.text || (u.attachments.length ? `[${u.attachments[0].category.toUpperCase()}]` : '(Thu hồi trước khi cài)');
        const meta = document.createElement('div');
        meta.className = 'right-item-sub';
        meta.textContent = `${u.message.isOutgoing ? 'Bạn' : (u.sender?.name || 'Thành viên')} · ${formatRelativeTime(u.message.unsentTimestampMs || u.message.timestampMs)}`;
        txt.append(title, meta);
        const ic = createIcon('undo', 15);
        ic.style.color = 'var(--fb-unsent-text)';
        btn.append(ic, txt);
        btn.addEventListener('click', () => {
          const el = chatTimeline.querySelector(`[data-mid="${CSS.escape(u.message.messageId)}"]`);
          if (el) {
            el.classList.remove('highlighted');
            void el.offsetWidth;
            el.classList.add('highlighted');
            el.scrollIntoView({ behavior: 'smooth', block: 'center' });
          }
        });
        list.appendChild(btn);
      }
      body.appendChild(list);
    }
    rightPanel.appendChild(body);
    return;
  }

  // --- View: Thread Path & Metadata ---
  if (state.rightView === 'info') {
    rightPanel.appendChild(makeSubHeader('Thông tin & đường dẫn'));
    const body = document.createElement('div');
    body.className = 'right-subbody';

    const makeInfoRow = (label, val) => {
      const box = document.createElement('div');
      box.style.cssText = 'padding:8px 10px;border-radius:8px;background:var(--fb-input-bg);display:flex;flex-direction:column;gap:3px';
      const l = document.createElement('div');
      l.style.cssText = 'font-size:11.5px;color:var(--fb-text-sec);font-weight:600';
      l.textContent = label;
      const v = document.createElement('div');
      v.style.cssText = 'font-size:13.5px;word-break:break-all;font-variant-numeric:tabular-nums';
      v.textContent = val;
      box.append(l, v);
      return box;
    };

    body.append(
      makeInfoRow('Nền tảng', platform === 'instagram' ? 'Instagram Direct' : 'Facebook Messenger'),
      makeInfoRow('Bảo mật', isE2ee ? 'Mã hóa đầu cuối (E2EE)' : 'Tiêu chuẩn (Cloud)'),
      makeInfoRow('Đường dẫn', threadPath),
      makeInfoRow('Thống kê', `${thread.totalCount} tin nhắn · ${thread.totalUnsentCount} tin thu hồi · ${mediaAtts.length} media`)
    );

    const actions = document.createElement('div');
    actions.style.cssText = 'display:flex;gap:8px;margin-top:4px';
    const copyPathBtn = document.createElement('button');
    copyPathBtn.className = 'fb-btn sm';
    copyPathBtn.style.flex = '1';
    copyPathBtn.append(createIcon('copy', 14), document.createTextNode('Chép link'));
    copyPathBtn.addEventListener('click', () => {
      navigator.clipboard?.writeText(threadUrl);
      copyPathBtn.replaceChildren(createIcon('check', 14), document.createTextNode('Đã chép'));
      setTimeout(() => copyPathBtn.replaceChildren(createIcon('copy', 14), document.createTextNode('Chép link')), 1400);
    });
    const openBtn = document.createElement('button');
    openBtn.className = 'fb-btn primary sm';
    openBtn.style.flex = '1';
    openBtn.append(createIcon('external', 14), document.createTextNode('Mở gốc'));
    openBtn.addEventListener('click', () => chrome.tabs.create({ url: threadUrl }));
    actions.append(copyPathBtn, openBtn);
    body.appendChild(actions);

    rightPanel.appendChild(body);
    return;
  }

  // --- View: Local Storage & Cache ---
  if (state.rightView === 'storage') {
    rightPanel.appendChild(makeSubHeader('Bộ nhớ cục bộ'));
    const body = document.createElement('div');
    body.className = 'right-subbody';

    const maxMB = state.settings?.maxStorageMB || 500;
    const usedBytes = state.stats?.totalBlobBytes || 0;
    const pct = Math.min(100, Math.round((usedBytes / (maxMB * 1024 * 1024)) * 100));

    const summary = document.createElement('div');
    summary.className = 'right-item-sub';
    summary.textContent = `Đang dùng ${formatBytes(usedBytes)} / ${maxMB} MB (${state.stats?.blobCount || 0} tệp media)`;

    const track = document.createElement('div');
    track.className = 'popup-quota-track';
    const fill = document.createElement('div');
    fill.className = 'popup-quota-fill';
    fill.style.width = `${pct}%`;
    track.appendChild(fill);

    const pruneBtn = document.createElement('button');
    pruneBtn.className = 'fb-btn sm';
    pruneBtn.textContent = 'Dọn cache tin thường (giữ tin thu hồi)';
    pruneBtn.addEventListener('click', async () => {
      pruneBtn.disabled = true;
      pruneBtn.textContent = 'Đang dọn...';
      await sendBg({ type: 'PRUNE_CACHE' });
      refreshAll();
    });

    body.append(summary, track, pruneBtn);
    rightPanel.appendChild(body);
  }
}

function exportActiveThread(timeline) {
  const { thread, items } = timeline;
  const platform = thread.platform || 'facebook';
  const payload = {
    app: 'Metakit+',
    platform,
    thread: thread.name,
    threadKey: thread.threadKey,
    url: buildMessengerThreadUrl(thread.threadKey, thread.transportKey, platform),
    exportedAt: new Date().toISOString(),
    messages: items.map((i) => ({
      messageId: i.message.messageId,
      sender: i.message.isOutgoing ? 'Bạn' : (i.sender?.name || i.message.senderId),
      sentAt: formatTimestamp(i.message.timestampMs),
      isUnsent: Boolean(i.message.isUnsent),
      unsentAt: i.message.isUnsent ? formatTimestamp(i.message.unsentTimestampMs) : null,
      text: i.message.text,
      editHistory: i.message.editHistory,
      attachments: i.attachments.map((a) => ({
        category: a.category,
        filename: a.filename,
        filesize: a.filesize,
        actionUrl: a.actionUrl,
        savedLocally: Boolean(a.blobKey),
      })),
    })),
  };
  const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
  downloadBlob(blob, `metakit-vault-${thread.threadKey}-${Date.now()}.json`, 'application/json');
}

// --- Top-level Bootstrap & Refresh ---
async function refreshAll() {
  const [settings, stats, res] = await Promise.all([
    getSettings(),
    getStats(),
    queryMessages({ onlyUnsent: false, limit: 1 }),
  ]);
  state.settings = settings;
  state.stats = stats;
  state.threads = res.threads;

  applyTheme(settings.theme);
  sidebarStats.textContent = `${stats.unsentCount} thu hồi · ${stats.totalMessages} tin · ${formatBytes(stats.totalBlobBytes)}`;

  if (!state.activeThreadKey || !state.threads.some((t) => t.threadKey === state.activeThreadKey)) {
    const withUnsent = state.threads.find((t) => t.unsent > 0);
    state.activeThreadKey = withUnsent?.threadKey || state.threads[0]?.threadKey || '';
  }

  renderThreadList();
  await loadActiveThread();
}

// --- Event Bindings ---
document.getElementById('threadFilterTabs').addEventListener('click', (e) => {
  const btn = e.target.closest('.fb-pill-tab');
  if (!btn) return;
  document.querySelectorAll('#threadFilterTabs .fb-pill-tab').forEach((b) => b.classList.remove('active'));
  btn.classList.add('active');
  state.threadFilter = btn.dataset.filter;
  renderThreadList();
});

threadSearch.addEventListener('input', () => {
  state.threadSearch = threadSearch.value;
  renderThreadList();
});

btnOnlyUnsent.addEventListener('click', () => {
  state.onlyUnsentInChat = !state.onlyUnsentInChat;
  btnOnlyUnsent.classList.toggle('active', state.onlyUnsentInChat);
  loadActiveThread();
});

btnPrevUnsent.addEventListener('click', () => jumpToUnsent(state.unsentCursor - 1));
btnNextUnsent.addEventListener('click', () => jumpToUnsent(state.unsentCursor + 1));

btnToggleRight.addEventListener('click', () => {
  state.rightOpen = !state.rightOpen;
  rightPanel.classList.toggle('collapsed', !state.rightOpen);
  btnToggleRight.classList.toggle('active', state.rightOpen);
});

let chatSearchTimer = null;
chatSearchInput.addEventListener('input', () => {
  clearTimeout(chatSearchTimer);
  chatSearchTimer = setTimeout(() => {
    state.chatSearch = chatSearchInput.value;
    loadActiveThread();
  }, 180);
});

btnCloseChatSearch.addEventListener('click', () => {
  chatSearchBar.classList.remove('open');
  if (state.chatSearch) {
    state.chatSearch = '';
    chatSearchInput.value = '';
    loadActiveThread();
  }
});

chatTimeline.addEventListener('scroll', () => {
  const distFromBottom = chatTimeline.scrollHeight - chatTimeline.scrollTop - chatTimeline.clientHeight;
  btnScrollBottom.classList.toggle('show', distFromBottom > 240);
});

btnScrollBottom.addEventListener('click', () => {
  chatTimeline.scrollTo({ top: chatTimeline.scrollHeight, behavior: 'smooth' });
});

document.getElementById('btnRefresh').addEventListener('click', refreshAll);

btnFetchNow.addEventListener('click', async () => {
  btnFetchNow.disabled = true;
  btnFetchNow.style.opacity = '0.5';
  await sendBg({ type: 'TRIGGER_AUTO_FETCH' });
  setTimeout(async () => {
    btnFetchNow.disabled = false;
    btnFetchNow.style.opacity = '1';
    await refreshAll();
  }, 1800);
});

btnTheme.addEventListener('click', async () => {
  const cur = state.settings?.theme || 'system';
  const isDarkNow =
    cur === 'dark' ||
    (cur === 'system' && !window.matchMedia('(prefers-color-scheme: light)').matches);
  const nextTheme = isDarkNow ? 'light' : 'dark';
  state.settings = await sendBg({ type: 'SAVE_SETTINGS', settings: { theme: nextTheme } });
  applyTheme(nextTheme);
});

// Settings modal
const boolFields = [
  'enabled',
  'showInlineRecovered',
  'showMediaDownloadButtons',
  'notifyBadge',
  'autoFetchEnabled',
  'saveImages',
  'saveGifs',
  'saveStickers',
  'saveVideos',
  'saveAudio',
  'saveFiles',
  'saveXmaThumbnails',
];

btnSettings.addEventListener('click', async () => {
  const s = await getSettings();
  document.getElementById('set_theme').value = s.theme || 'system';
  for (const k of boolFields) {
    const el = document.getElementById(`set_${k}`);
    if (el) el.checked = Boolean(s[k]);
  }
  document.getElementById('set_autoFetchPages').value = s.autoFetchPages || 3;
  document.getElementById('set_maxFileSizeMB').value = s.maxFileSizeMB || 50;
  document.getElementById('set_maxStorageMB').value = s.maxStorageMB || 500;
  settingsModal.classList.add('open');
});

btnCloseSettings.addEventListener('click', () => settingsModal.classList.remove('open'));
settingsModal.addEventListener('click', (e) => {
  if (e.target === settingsModal) settingsModal.classList.remove('open');
});

document.getElementById('btnSaveSettings').addEventListener('click', async () => {
  const next = { theme: document.getElementById('set_theme').value || 'system' };
  for (const k of boolFields) {
    const el = document.getElementById(`set_${k}`);
    if (el) next[k] = el.checked;
  }
  next.autoFetchPages = Math.max(1, Math.min(20, Number(document.getElementById('set_autoFetchPages').value) || 3));
  next.maxFileSizeMB = Math.max(5, Number(document.getElementById('set_maxFileSizeMB').value) || 50);
  next.maxStorageMB = Math.max(100, Number(document.getElementById('set_maxStorageMB').value) || 500);
  await sendBg({ type: 'SAVE_SETTINGS', settings: next });
  settingsModal.classList.remove('open');
  refreshAll();
});

document.getElementById('btnModalPrune').addEventListener('click', async () => {
  await sendBg({ type: 'PRUNE_CACHE' });
  refreshAll();
});

document.getElementById('btnModalClearAll').addEventListener('click', async () => {
  if (!confirm('Xóa toàn bộ tin nhắn và media đã lưu? Hành động này không thể hoàn tác.')) return;
  await sendBg({ type: 'CLEAR_ALL' });
  settingsModal.classList.remove('open');
  refreshAll();
});

window.addEventListener('beforeunload', revokeAllUrls);

readHash();
refreshAll();
