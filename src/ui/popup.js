import {
  avatarColorForKey,
  buildMessengerThreadUrl,
  formatBreadcrumb,
  formatBytes,
  formatDuration,
  formatMessengerPath,
  formatRelativeTime,
  initialsForName,
  isValidHttpUrl,
} from '../shared/constants.js';
import { getMediaBlob, getSettings, getStats, queryMessages } from '../shared/db.js';
import { createIcon } from './icons.js';

const toggleEnabled = document.getElementById('toggleEnabled');
const statusMetrics = document.getElementById('statusMetrics');
const statusState = document.getElementById('statusState');
const quotaText = document.getElementById('quotaText');
const quotaFill = document.getElementById('quotaFill');
const recentList = document.getElementById('recentList');
const btnOpenVault = document.getElementById('btnOpenVault');
const btnOpenVaultTop = document.getElementById('btnOpenVaultTop');
const btnFetchNow = document.getElementById('btnFetchNow');
const btnPrune = document.getElementById('btnPrune');
const popupTabs = document.getElementById('popupTabs');

btnFetchNow.appendChild(createIcon('refresh', 18));
btnOpenVaultTop.appendChild(createIcon('vault', 18));

let currentMode = 'unsent'; // 'unsent' | 'recent'
const activeUrls = new Set();

function revokeAllUrls() {
  for (const u of activeUrls) {
    try { URL.revokeObjectURL(u); } catch {}
  }
  activeUrls.clear();
}

function sendBg(msg) {
  return new Promise((resolve) => {
    chrome.runtime.sendMessage(msg, (resp) => resolve(resp?.ok ? resp.data : null));
  });
}

function applyTheme(theme) {
  if (theme === 'dark' || theme === 'light') {
    document.documentElement.setAttribute('data-theme', theme);
  } else {
    document.documentElement.removeAttribute('data-theme');
  }
}

function makeAvatar(name, avatarUrl, key, { isE2ee = false, platform = 'facebook', size = 48 } = {}) {
  const wrap = document.createElement('div');
  wrap.className = 'fb-avatar-wrap';

  const fallback = () => {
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
    img.onerror = () => img.replaceWith(fallback());
    wrap.appendChild(img);
  } else {
    wrap.appendChild(fallback());
  }

  if (platform === 'instagram') {
    const badge = document.createElement('span');
    badge.className = 'fb-e2ee-dot ig-dot';
    badge.title = 'Instagram Direct';
    badge.appendChild(createIcon('instagram', 10));
    wrap.appendChild(badge);
  } else if (isE2ee) {
    const badge = document.createElement('span');
    badge.className = 'fb-e2ee-dot';
    badge.title = 'Đoạn chat mã hóa đầu cuối (E2EE)';
    badge.appendChild(createIcon('lock', 10));
    wrap.appendChild(badge);
  }

  return wrap;
}

function buildAttachmentSummaryEl(atts) {
  const frag = document.createDocumentFragment();
  if (!atts || !atts.length) return frag;
  const first = atts[0];
  const iconMap = {
    image: 'image',
    gif: 'image',
    video: 'video',
    audio: 'audio',
    sticker: 'sticker',
    file: 'file',
    xma: 'link',
  };
  const labelMap = {
    image: atts.length > 1 ? `${atts.length} ảnh` : 'Ảnh',
    gif: 'GIF',
    video: first.playableDurationMs ? `Video · ${formatDuration(first.playableDurationMs)}` : 'Video',
    audio: first.playableDurationMs ? `Ghi âm · ${formatDuration(first.playableDurationMs)}` : 'Ghi âm',
    sticker: 'Nhãn dán',
    file: first.filename || 'Tệp đính kèm',
    xma: first.titleText || 'Liên kết',
  };
  frag.appendChild(createIcon(iconMap[first.category] || 'file', 13));
  const sp = document.createElement('span');
  sp.textContent = labelMap[first.category] || 'Đính kèm';
  frag.appendChild(sp);
  return frag;
}

async function render() {
  revokeAllUrls();
  const [settings, stats, res] = await Promise.all([
    getSettings(),
    getStats(),
    queryMessages({ onlyUnsent: currentMode === 'unsent', limit: 15 }),
  ]);

  applyTheme(settings.theme);
  toggleEnabled.checked = Boolean(settings.enabled);
  statusState.textContent = settings.enabled ? 'Đang lưu Facebook & Instagram' : 'Đang tạm dừng';

  statusMetrics.textContent = '';
  const unsentStrong = document.createElement('span');
  unsentStrong.className = 'unsent-num';
  unsentStrong.textContent = String(stats.unsentCount || 0);
  statusMetrics.append(
    unsentStrong,
    ' thu hồi · ',
    Object.assign(document.createElement('strong'), { textContent: String(stats.totalMessages || 0) }),
    ' tin · ',
    Object.assign(document.createElement('strong'), { textContent: String(stats.blobCount || 0) }),
    ' media'
  );

  const maxBytes = (settings.maxStorageMB || 500) * 1024 * 1024;
  const pct = Math.min(100, Math.round(((stats.totalBlobBytes || 0) / maxBytes) * 100));
  quotaText.textContent = `${formatBytes(stats.totalBlobBytes || 0)} / ${settings.maxStorageMB || 500} MB`;
  quotaFill.style.width = `${pct}%`;

  const threadMetaMap = new Map(res.threads.map((t) => [t.threadKey, t]));

  recentList.textContent = '';
  if (!res.items.length) {
    const empty = document.createElement('div');
    empty.className = 'fb-empty';
    empty.appendChild(createIcon('undo', 28));
    const title = document.createElement('div');
    title.className = 'fb-empty-title';
    title.textContent = currentMode === 'unsent' ? 'Chưa có tin nhắn thu hồi' : 'Chưa có tin nhắn đã lưu';
    const sub = document.createElement('div');
    sub.className = 'fb-empty-sub';
    sub.textContent = 'Mở Facebook, Messenger hoặc Instagram để Metakit+ tự động đồng bộ tin nhắn & media.';
    empty.append(title, sub);
    recentList.appendChild(empty);
    return;
  }

  for (const item of res.items) {
    const { message, attachments, sender, thread } = item;
    const tMeta = threadMetaMap.get(message.threadKey);
    const threadName = thread?.name || tMeta?.name || sender?.name || `Đoạn chat ${message.threadKey.slice(-6)}`;
    const senderName = sender?.name || (message.isOutgoing ? 'Bạn' : `ID ${message.senderId.slice(-6)}`);
    const platform = message.platform || thread?.platform || tMeta?.platform || 'facebook';
    const isE2ee = message.transportKey === 'WhatsApp' || tMeta?.transportKey === 'WhatsApp';
    const transport = isE2ee ? 'WhatsApp' : 'FBBroker';
    const avatarUrl = thread?.avatarUrl || tMeta?.avatarUrl || sender?.avatarUrl || '';
    const threadUrl = buildMessengerThreadUrl(message.threadKey, transport, platform);

    const row = document.createElement('div');
    row.className = 'popup-row';
    row.appendChild(makeAvatar(threadName, avatarUrl, message.threadKey || message.senderId, {
      isE2ee,
      platform,
      size: 48,
    }));

    const body = document.createElement('div');
    body.className = 'popup-row-body';

    const top = document.createElement('div');
    top.className = 'popup-row-top';
    const crumb = document.createElement('span');
    crumb.className = 'popup-breadcrumb';
    crumb.textContent = formatBreadcrumb(threadName, senderName, message.isOutgoing);
    const time = document.createElement('span');
    time.className = 'popup-time';
    time.textContent = formatRelativeTime(message.unsentTimestampMs || message.timestampMs);
    top.append(crumb, time);

    const snip = document.createElement('div');
    snip.className = `popup-snippet ${message.text ? 'has-text' : ''}`;
    if (message.isUnsent) {
      const uIcon = createIcon('undo', 12);
      uIcon.style.color = 'var(--fb-unsent-text)';
      snip.appendChild(uIcon);
    }
    if (message.text) {
      const tSpan = document.createElement('span');
      tSpan.style.overflow = 'hidden';
      tSpan.style.textOverflow = 'ellipsis';
      tSpan.textContent = message.text;
      snip.appendChild(tSpan);
    } else if (attachments.length) {
      snip.appendChild(buildAttachmentSummaryEl(attachments));
    } else {
      const mSpan = document.createElement('span');
      mSpan.textContent = 'Thu hồi trước khi cài extension';
      snip.appendChild(mSpan);
    }

    const pathBar = document.createElement('div');
    pathBar.className = 'popup-path-bar';
    const pathEl = document.createElement('span');
    pathEl.className = 'popup-path';
    pathEl.textContent = formatMessengerPath(message.threadKey, transport, platform);
    pathEl.title = threadUrl;

    const jumpBtn = document.createElement('button');
    jumpBtn.className = 'popup-jump-btn';
    jumpBtn.title = platform === 'instagram' ? 'Mở đoạn chat này trên Instagram' : 'Mở đoạn chat này trên Messenger';
    jumpBtn.append(document.createTextNode(platform === 'instagram' ? 'Mở IG' : 'Mở chat'), createIcon('external', 11));
    jumpBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      chrome.tabs.create({ url: threadUrl });
    });
    pathBar.append(pathEl, jumpBtn);

    body.append(top, snip, pathBar);
    row.appendChild(body);

    const visualAtt = attachments.find((a) => a.blobKey && (a.category === 'image' || a.category === 'gif' || a.category === 'sticker')) ||
      attachments.find((a) => a.previewBlobKey);
    if (visualAtt) {
      const blobKey = visualAtt.category === 'video' ? visualAtt.previewBlobKey : visualAtt.blobKey;
      if (blobKey) {
        getMediaBlob(blobKey).then((rec) => {
          if (rec?.blob && row.isConnected) {
            const url = URL.createObjectURL(rec.blob);
            activeUrls.add(url);
            const img = document.createElement('img');
            img.className = 'popup-thumb';
            img.src = url;
            img.alt = '';
            row.appendChild(img);
          }
        }).catch(() => {});
      }
    }

    row.addEventListener('click', () => {
      const hash = `#thread=${encodeURIComponent(message.threadKey)}&msg=${encodeURIComponent(message.messageId)}`;
      chrome.tabs.create({ url: chrome.runtime.getURL(`src/ui/vault.html${hash}`) });
    });

    recentList.appendChild(row);
  }
}

popupTabs.addEventListener('click', (e) => {
  const btn = e.target.closest('.fb-pill-tab');
  if (!btn) return;
  popupTabs.querySelectorAll('.fb-pill-tab').forEach((b) => b.classList.remove('active'));
  btn.classList.add('active');
  currentMode = btn.dataset.mode;
  render();
});

toggleEnabled.addEventListener('change', async () => {
  await sendBg({ type: 'SAVE_SETTINGS', settings: { enabled: toggleEnabled.checked } });
  render();
});

const openVault = () => chrome.tabs.create({ url: chrome.runtime.getURL('src/ui/vault.html') });
btnOpenVault.addEventListener('click', openVault);
btnOpenVaultTop.addEventListener('click', openVault);

btnFetchNow.addEventListener('click', async () => {
  btnFetchNow.disabled = true;
  btnFetchNow.style.opacity = '0.5';
  await sendBg({ type: 'TRIGGER_AUTO_FETCH' });
  setTimeout(() => {
    btnFetchNow.disabled = false;
    btnFetchNow.style.opacity = '1';
    render();
  }, 1400);
});

btnPrune.addEventListener('click', async () => {
  btnPrune.disabled = true;
  btnPrune.textContent = 'Đang dọn...';
  await sendBg({ type: 'PRUNE_CACHE' });
  btnPrune.disabled = false;
  btnPrune.textContent = 'Dọn cache';
  render();
});

window.addEventListener('unload', revokeAllUrls);

render();
