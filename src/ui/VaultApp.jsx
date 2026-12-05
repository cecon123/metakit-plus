import React, { useState, useEffect, useCallback, useRef, useMemo } from 'react';
import {
  Search,
  RefreshCw,
  Sun,
  Moon,
  Settings,
  Info,
  ExternalLink,
  Copy,
  Check,
  Trash2,
  RotateCcw,
  Download,
  X,
  ChevronLeft,
  ChevronRight,
  ChevronUp,
  ChevronDown,
  ArrowLeft,
  ArrowDown,
  Lock,
  Image as ImageIcon,
  Film,
  FileText,
  Mic,
  Link2,
  HardDrive,
  Play,
  Instagram,
  MessageCircle,
  Share,
  Upload,
  FileCode2,
  FileJson,
  EyeOff,
} from 'lucide-react';
import {
  buildMessengerThreadUrl,
  extFromMime,
  formatBytes,
  formatDuration,
  formatMessengerPath,
  formatRelativeTime,
  formatTimestamp,
  getAttachmentFallbackUrl,
  getMeaningfulEditHistory,
  isRenderableAttachment,
  isSystemNoticeText,
} from '../shared/constants.js';
import {
  exportVaultBackup,
  getMediaBlob,
  getSettings,
  getStats,
  getThreadTimeline,
  importVaultBackup,
  queryMessages,
} from '../shared/db.js';
import { buildConversationHtml } from '../shared/html-export.js';
import { Avatar } from './components/Avatar.jsx';

function sendBg(msg) {
  return new Promise((resolve) => {
    chrome.runtime.sendMessage(msg, (resp) => resolve(resp?.ok ? resp.data : null));
  });
}

function fmtCompactDate(ts = Date.now()) {
  const d = new Date(ts);
  const pad = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}`;
}

function cleanSlug(raw) {
  return String(raw || '')
    .normalize('NFC')
    .replace(/[<>:"/\\|?*\u0000-\u001f]+/g, '')
    .replace(/\s+/g, '_')
    .replace(/^[_.-]+|[_.-]+$/g, '')
    .slice(0, 32);
}

function downloadBlob(blob, filename, mimeType, contextLabel = '') {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  const ext = extFromMime(mimeType || blob.type) || 'bin';
  const isRandomName = !filename || /^(image|video|audio|audioclip)[-_]?\d{8,}|^[A-Za-z0-9_-]{18,}$/i.test(filename.replace(/\.[^.]+$/, ''));
  if (isRandomName) {
    const slug = cleanSlug(contextLabel) || 'metakit';
    a.download = `${slug}_${fmtCompactDate()}.${ext}`;
  } else {
    a.download = /\.[a-z0-9]{2,5}$/i.test(filename) ? filename : `${filename}.${ext}`;
  }
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 5000);
}

function formatDividerDate(ms) {
  const d = new Date(ms || Date.now());
  return d.toLocaleTimeString('vi-VN', { hour: '2-digit', minute: '2-digit' }) +
    ', ' + d.toLocaleDateString('vi-VN', { day: '2-digit', month: '2-digit', year: 'numeric' });
}

function formatMonthHeading(ms) {
  const d = new Date(ms || Date.now());
  const nowYear = new Date().getFullYear();
  const month = d.getMonth() + 1;
  return d.getFullYear() === nowYear ? `Tháng ${month}` : `Tháng ${month}, ${d.getFullYear()}`;
}

function useBlobUrl(blobKey) {
  const [data, setData] = useState({ url: '', blob: null, mimeType: '' });

  useEffect(() => {
    if (!blobKey) {
      setData({ url: '', blob: null, mimeType: '' });
      return;
    }
    let alive = true;
    let objUrl = '';
    getMediaBlob(blobKey).then((rec) => {
      if (alive && rec?.blob) {
        objUrl = URL.createObjectURL(rec.blob);
        setData({ url: objUrl, blob: rec.blob, mimeType: rec.mimeType || rec.blob.type || '' });
      }
    }).catch(() => {});
    return () => {
      alive = false;
      if (objUrl) {
        try { URL.revokeObjectURL(objUrl); } catch {}
      }
    };
  }, [blobKey]);

  return data;
}

function MessageAttachment({ att, onOpenMedia }) {
  const cat = att.category || 'other';
  const mainMedia = useBlobUrl(att.blobKey);
  const previewMedia = useBlobUrl(att.previewBlobKey);
  const [remoteFailed, setRemoteFailed] = useState(false);
  const fallbackUrl = useMemo(() => getAttachmentFallbackUrl(att), [att]);

  useEffect(() => {
    setRemoteFailed(false);
  }, [att.id, fallbackUrl]);

  if (cat === 'xma') {
    const xmaRemote = [att.previewUrl, att.imageUrl, att.previewUrlFallback].find((u) => typeof u === 'string' && /^https?:\/\//i.test(u));
    const imgUrl = mainMedia.url || previewMedia.url || (!remoteFailed ? xmaRemote : '');
    const imgBlob = mainMedia.blob || previewMedia.blob;
    const imgMime = mainMedia.mimeType || previewMedia.mimeType;
    return (
      <div className="msg-xma-card">
        {imgUrl && (
          <div className="msg-media-box" style={{ border: 0, borderRadius: 0 }}>
            <img
              className="t-img"
              style={{ width: '100%' }}
              src={imgUrl}
              alt={att.titleText || ''}
              onError={() => { if (!mainMedia.url && !previewMedia.url) setRemoteFailed(true); }}
              onClick={() => (imgBlob ? onOpenMedia(att, [att]) : window.open(imgUrl, '_blank', 'noopener,noreferrer'))}
            />
            {imgBlob && (
              <button
                className="fb-icon-btn sm msg-media-dl"
                data-tip="Tải ảnh xem trước"
                onClick={(e) => {
                  e.stopPropagation();
                  downloadBlob(imgBlob, att.titleText || 'attachment', imgMime);
                }}
              >
                <Download size={14} strokeWidth={2.2} />
              </button>
            )}
          </div>
        )}
        {(att.titleText || att.subtitleText || att.actionUrl) && (
          <div className="msg-xma-body">
            {att.titleText && <div className="msg-xma-title">{att.titleText}</div>}
            {att.subtitleText && <div className="msg-file-sub">{att.subtitleText}</div>}
            {att.actionUrl && /^https?:\/\//i.test(att.actionUrl) && (
              <a className="msg-xma-url" href={att.actionUrl} target="_blank" rel="noopener noreferrer">
                {att.actionUrl}
              </a>
            )}
          </div>
        )}
      </div>
    );
  }

  if (cat === 'file' || (!mainMedia.blob && cat !== 'image' && cat !== 'gif' && cat !== 'video' && cat !== 'sticker')) {
    if (!mainMedia.blob && cat === 'audio' && fallbackUrl && !remoteFailed) {
      return (
        <div className="msg-audio-card">
          <audio src={fallbackUrl} controls preload="metadata" onError={() => setRemoteFailed(true)} />
          <div className="msg-audio-meta">
            <span>{att.playableDurationMs ? `Tin nhắn thoại · ${formatDuration(att.playableDurationMs)}` : 'Tin nhắn thoại (URL gốc)'}</span>
            <a className="msg-xma-url" href={fallbackUrl} target="_blank" rel="noopener noreferrer" style={{ marginLeft: 'auto' }}>
              Mở URL gốc ↗
            </a>
          </div>
        </div>
      );
    }
    const FileIcon = cat === 'audio' ? Mic : FileText;
    return (
      <div className="msg-file-card">
        <div className="msg-file-icon">
          <FileIcon size={18} strokeWidth={2} />
        </div>
        <div className="msg-file-meta">
          <div className="msg-file-name">{att.filename || (cat === 'audio' ? 'Tin nhắn thoại' : 'Tệp đính kèm')}</div>
          <div className="msg-file-sub">
            {mainMedia.blob
              ? `${formatBytes(mainMedia.blob.size)} · ${mainMedia.mimeType || att.mimeType || 'file'}`
              : att.blobStatus === 'skipped_large'
                ? `Vượt giới hạn (${formatBytes(att.filesize)})`
                : att.filesize ? `Chưa có bản lưu (${formatBytes(att.filesize)})` : 'Chưa có bản lưu cục bộ'}
          </div>
          {!mainMedia.blob && fallbackUrl && (
            <a className="msg-xma-url" href={fallbackUrl} target="_blank" rel="noopener noreferrer">
              Mở / tải từ URL gốc ↗
            </a>
          )}
        </div>
        {mainMedia.blob ? (
          <button
            className="fb-icon-btn sm"
            data-tip="Tải tệp"
            onClick={() => downloadBlob(mainMedia.blob, att.filename, mainMedia.mimeType)}
          >
            <Download size={14} strokeWidth={2.2} />
          </button>
        ) : fallbackUrl ? (
          <a
            className="fb-icon-btn sm"
            href={fallbackUrl}
            target="_blank"
            rel="noopener noreferrer"
            data-tip="Mở URL gốc"
          >
            <ExternalLink size={14} strokeWidth={2.2} />
          </a>
        ) : null}
      </div>
    );
  }

  if (!mainMedia.blob) {
    // Fallback to saved CDN URL for images/GIFs/stickers/videos when local blob wasn't cached yet
    if (fallbackUrl && !remoteFailed) {
      if (cat === 'sticker') {
        return (
          <div className="msg-media-box sticker-box">
            <img className="t-sticker" src={fallbackUrl} alt="Sticker" onError={() => setRemoteFailed(true)} />
          </div>
        );
      }
      if (cat === 'image' || cat === 'gif') {
        return (
          <div className="msg-media-box">
            <img
              className="t-img"
              src={fallbackUrl}
              alt={att.filename || ''}
              onError={() => setRemoteFailed(true)}
              onClick={() => window.open(fallbackUrl, '_blank', 'noopener,noreferrer')}
            />
            <a
              className="fb-icon-btn sm msg-media-dl"
              href={fallbackUrl}
              target="_blank"
              rel="noopener noreferrer"
              data-tip="Mở URL gốc"
              onClick={(e) => e.stopPropagation()}
            >
              <ExternalLink size={14} strokeWidth={2.2} />
            </a>
          </div>
        );
      }
      if (cat === 'video') {
        return (
          <div className="msg-media-box">
            <video
              src={fallbackUrl}
              poster={previewMedia.url || undefined}
              controls
              preload="metadata"
              onError={() => setRemoteFailed(true)}
            />
            <a
              className="fb-icon-btn sm msg-media-dl"
              href={fallbackUrl}
              target="_blank"
              rel="noopener noreferrer"
              data-tip="Mở URL gốc"
              onClick={(e) => e.stopPropagation()}
            >
              <ExternalLink size={14} strokeWidth={2.2} />
            </a>
          </div>
        );
      }
    }

    const MissingIcon = cat === 'video' ? Film : ImageIcon;
    return (
      <div className="msg-file-card">
        <div className="msg-file-icon">
          <MissingIcon size={18} strokeWidth={2} />
        </div>
        <div className="msg-file-meta">
          <div className="msg-file-name">{att.filename || cat.toUpperCase()}</div>
          <div className="msg-file-sub">
            {att.filesize ? `Chưa có bản lưu (${formatBytes(att.filesize)})` : 'Chưa có bản lưu cục bộ'}
          </div>
          {fallbackUrl && (
            <a className="msg-xma-url" href={fallbackUrl} target="_blank" rel="noopener noreferrer">
              Mở / tải từ URL gốc ↗
            </a>
          )}
        </div>
      </div>
    );
  }

  if (cat === 'sticker') {
    return (
      <div className="msg-media-box sticker-box">
        <img className="t-sticker" src={mainMedia.url} alt="Sticker" />
      </div>
    );
  }

  if (cat === 'image' || cat === 'gif') {
    return (
      <div className="msg-media-box">
        <img
          className="t-img"
          src={mainMedia.url}
          alt={att.filename || ''}
          onClick={() => onOpenMedia(att)}
        />
        <button
          className="fb-icon-btn sm msg-media-dl"
          data-tip="Tải xuống"
          onClick={(e) => {
            e.stopPropagation();
            downloadBlob(mainMedia.blob, att.filename, mainMedia.mimeType);
          }}
        >
          <Download size={14} strokeWidth={2.2} />
        </button>
      </div>
    );
  }

  if (cat === 'video') {
    return (
      <div className="msg-media-box">
        <video src={mainMedia.url} poster={previewMedia.url || undefined} controls preload="metadata" />
        <button
          className="fb-icon-btn sm msg-media-dl"
          data-tip={`Tải video (${formatBytes(mainMedia.blob.size)})`}
          onClick={(e) => {
            e.stopPropagation();
            downloadBlob(mainMedia.blob, att.filename || 'video.mp4', mainMedia.mimeType);
          }}
        >
          <Download size={14} strokeWidth={2.2} />
        </button>
      </div>
    );
  }

  if (cat === 'audio') {
    return (
      <div className="msg-media-box">
        <audio src={mainMedia.url} controls />
        <div className="audio-foot">
          <span>
            Tin nhắn thoại{att.playableDurationMs ? ` · ${formatDuration(att.playableDurationMs)}` : ''} · {formatBytes(mainMedia.blob.size)}
          </span>
          <button
            className="fb-icon-btn ghost sm"
            data-tip="Tải audio"
            onClick={() => downloadBlob(mainMedia.blob, att.filename || 'audio.m4a', mainMedia.mimeType)}
          >
            <Download size={13} strokeWidth={2.2} />
          </button>
        </div>
      </div>
    );
  }

  return null;
}

function MediaGridTile({ att, onClick }) {
  const bKey = att.category === 'video' ? (att.previewBlobKey || att.blobKey) : att.blobKey;
  const media = useBlobUrl(bKey);
  const [remoteFailed, setRemoteFailed] = useState(false);
  const remoteThumb = useMemo(() => {
    if (att.category === 'video') {
      return [att.previewUrl, att.imageUrl, att.previewUrlFallback].find((u) => typeof u === 'string' && /^https?:\/\//i.test(u)) || '';
    }
    return getAttachmentFallbackUrl(att);
  }, [att]);
  const fallbackVideoUrl = att.category === 'video' ? getAttachmentFallbackUrl(att) : '';

  useEffect(() => {
    setRemoteFailed(false);
  }, [att.id, remoteThumb]);

  const src = media.url || (!remoteFailed ? (remoteThumb || fallbackVideoUrl) : '');
  if (!src) return null;
  const isRawVideo = att.category === 'video' && ((media.url && !att.previewBlobKey) || (!media.url && !remoteThumb && Boolean(fallbackVideoUrl)));

  return (
    <div className="media-tile" onClick={onClick}>
      {isRawVideo ? (
        <video src={src} muted preload="metadata" onError={() => { if (!media.url) setRemoteFailed(true); }} />
      ) : (
        <img src={src} alt={att.filename || ''} onError={() => { if (!media.url) setRemoteFailed(true); }} />
      )}
      {att.category === 'video' && (
        <div className="media-tile-play">
          <Play size={18} fill="currentColor" strokeWidth={2} />
        </div>
      )}
    </div>
  );
}

function CopyButton({ text, label = '' }) {
  const [copied, setCopied] = useState(false);
  const handleCopy = () => {
    navigator.clipboard?.writeText(text);
    setCopied(true);
    setTimeout(() => setCopied(false), 1400);
  };
  if (label) {
    return (
      <button className="fb-btn sm" style={{ flex: 1 }} onClick={handleCopy}>
        {copied ? <Check size={14} strokeWidth={2.2} /> : <Copy size={14} strokeWidth={2} />}
        <span>{copied ? 'Đã chép' : label}</span>
      </button>
    );
  }
  return (
    <button
      className="fb-icon-btn ghost sm"
      data-tip={copied ? 'Đã chép' : 'Sao chép'}
      aria-label="Sao chép"
      onClick={handleCopy}
    >
      {copied ? <Check size={14} strokeWidth={2.2} /> : <Copy size={14} strokeWidth={2} />}
    </button>
  );
}

export function VaultApp() {
  const [threadFilter, setThreadFilter] = useState('all');
  const [threadSearch, setThreadSearch] = useState('');
  const [activeThreadKey, setActiveThreadKey] = useState('');
  const [onlyUnsentInChat, setOnlyUnsentInChat] = useState(false);
  const [chatSearchOpen, setChatSearchOpen] = useState(false);
  const [chatSearch, setChatSearch] = useState('');
  const [rightOpen, setRightOpen] = useState(() => window.innerWidth >= 1180);
  const [rightView, setRightView] = useState('main');
  const [mediaTab, setMediaTab] = useState('media');
  const [mediaSubFilter, setMediaSubFilter] = useState('all');
  const [highlightMsgId, setHighlightMsgId] = useState('');
  const [threads, setThreads] = useState([]);
  const [timeline, setTimeline] = useState(null);
  const [settings, setSettings] = useState(null);
  const [stats, setStats] = useState({ unsentCount: 0, totalMessages: 0, blobCount: 0, totalBlobBytes: 0 });
  const [syncing, setSyncing] = useState(false);
  const [showScrollBottom, setShowScrollBottom] = useState(false);
  const [unsentCursor, setUnsentCursor] = useState(0);
  const [refreshNonce, setRefreshNonce] = useState(0);

  // Settings modal state
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [draftSettings, setDraftSettings] = useState(null);

  // Export menu & Backup/Restore state
  const [exportMenuOpen, setExportMenuOpen] = useState(false);
  const exportMenuRef = useRef(null);
  const [exportingHtml, setExportingHtml] = useState(false);
  const [backupLightOnly, setBackupLightOnly] = useState(false);
  const [backupBusy, setBackupBusy] = useState(false);
  const [backupStatus, setBackupStatus] = useState('');
  const restoreInputRef = useRef(null);

  // Lightbox state
  const [lightbox, setLightbox] = useState({ open: false, items: [], idx: 0 });
  const lightboxUrlsRef = useRef([]);

  const timelineRef = useRef(null);
  const chatSearchInputRef = useRef(null);
  const filmstripRef = useRef(null);

  const revokeLightboxUrls = useCallback(() => {
    for (const u of lightboxUrlsRef.current) {
      try { URL.revokeObjectURL(u); } catch {}
    }
    lightboxUrlsRef.current = [];
  }, []);

  const applyTheme = useCallback((theme) => {
    if (theme === 'dark' || theme === 'light') {
      document.documentElement.setAttribute('data-theme', theme);
    } else {
      document.documentElement.removeAttribute('data-theme');
    }
  }, []);

  const isDarkNow = useMemo(() => {
    const t = settings?.theme || 'system';
    return t === 'dark' || (t !== 'light' && !window.matchMedia('(prefers-color-scheme: light)').matches);
  }, [settings?.theme]);

  // Auto-collapse right panel when viewport narrows below 1180px so chat header never crowds
  useEffect(() => {
    const mq = window.matchMedia('(max-width: 1180px)');
    const onChange = (e) => {
      if (e.matches) setRightOpen(false);
    };
    mq.addEventListener?.('change', onChange);
    return () => mq.removeEventListener?.('change', onChange);
  }, []);

  // Initial hash parse
  useEffect(() => {
    const hash = (location.hash || '').replace(/^#/, '');
    if (!hash) return;
    const params = new URLSearchParams(hash);
    if (params.get('thread')) setActiveThreadKey(params.get('thread'));
    if (params.get('msg')) setHighlightMsgId(params.get('msg'));
  }, []);

  const refreshAll = useCallback(async () => {
    const [s, st, res] = await Promise.all([
      getSettings(),
      getStats(),
      queryMessages({ onlyUnsent: false, limit: 1 }),
    ]);
    setSettings(s);
    setStats(st);
    setThreads(res.threads || []);
    setRefreshNonce((n) => n + 1);
    applyTheme(s.theme);
    document.documentElement.classList.toggle('metakit-privacy-blur', Boolean(s.privacyBlur));

    setActiveThreadKey((prev) => {
      if (prev && (res.threads || []).some((t) => t.threadKey === prev)) return prev;
      const withUnsent = (res.threads || []).find((t) => t.unsent > 0);
      return withUnsent?.threadKey || res.threads?.[0]?.threadKey || '';
    });
  }, [applyTheme]);

  useEffect(() => {
    refreshAll();
  }, [refreshAll]);

  // Sync live settings (e.g. Alt+B Privacy Blur toggled from Messenger/Popup) & Alt+B shortcut in Vault
  useEffect(() => {
    const onMsg = (msg) => {
      if (msg?.type === 'SETTINGS_UPDATED' && msg.settings) {
        setSettings(msg.settings);
        applyTheme(msg.settings.theme);
        document.documentElement.classList.toggle('metakit-privacy-blur', Boolean(msg.settings.privacyBlur));
      }
    };
    try {
      chrome.runtime?.onMessage?.addListener(onMsg);
    } catch {}
    const onKey = (ev) => {
      if (ev.altKey && !ev.ctrlKey && !ev.metaKey && !ev.shiftKey && ev.code === 'KeyB') {
        const tag = (ev.target?.tagName || '').toLowerCase();
        if (tag === 'input' || tag === 'textarea') return;
        ev.preventDefault();
        setSettings((prev) => {
          const nextBlur = !prev?.privacyBlur;
          document.documentElement.classList.toggle('metakit-privacy-blur', nextBlur);
          sendBg({ type: 'SAVE_SETTINGS', settings: { privacyBlur: nextBlur } });
          return prev ? { ...prev, privacyBlur: nextBlur } : prev;
        });
      }
    };
    document.addEventListener('keydown', onKey);
    return () => {
      try { chrome.runtime?.onMessage?.removeListener(onMsg); } catch {}
      document.removeEventListener('keydown', onKey);
    };
  }, [applyTheme]);

  // Load active thread timeline
  useEffect(() => {
    if (!activeThreadKey) {
      setTimeline(null);
      return;
    }
    let alive = true;
    const timer = setTimeout(async () => {
      const tl = await getThreadTimeline(activeThreadKey, {
        onlyUnsent: onlyUnsentInChat,
        search: chatSearch,
      });
      if (!alive) return;
      setTimeline(tl);
      const unsentList = (tl.items || []).filter(
        (x) => x.message.isUnsent && (Boolean(x.message.text?.trim()) || x.attachments?.length > 0)
      );
      setUnsentCursor(Math.max(0, unsentList.length - 1));
    }, chatSearch ? 140 : 0);
    return () => {
      alive = false;
      clearTimeout(timer);
    };
  }, [activeThreadKey, onlyUnsentInChat, chatSearch, refreshNonce]);

  // Scroll to highlighted message or bottom when timeline changes
  useEffect(() => {
    if (!timeline || !timelineRef.current) return;
    if (highlightMsgId) {
      const target = timelineRef.current.querySelector(`[data-mid="${CSS.escape(highlightMsgId)}"]`);
      if (target) {
        target.classList.add('highlighted');
        target.scrollIntoView({ behavior: 'smooth', block: 'center' });
        setHighlightMsgId('');
        return;
      }
    }
    timelineRef.current.scrollTop = timelineRef.current.scrollHeight;
  }, [timeline, highlightMsgId]);

  const visibleThreads = useMemo(() => {
    const q = threadSearch.trim().toLowerCase();
    return threads.filter((t) => {
      if (threadFilter === 'unsent' && !t.unsent) return false;
      if (threadFilter === 'edited' && !t.edited) return false;
      if (threadFilter === 'instagram' && t.platform !== 'instagram') return false;
      if (q) {
        const hay = `${t.name} ${t.lastMessagePreview} ${t.threadKey}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [threads, threadFilter, threadSearch]);

  const unsentMessages = useMemo(
    () => (timeline?.items || []).filter((x) => x.message.isUnsent && (Boolean(x.message.text?.trim()) || x.attachments?.length > 0)),
    [timeline]
  );

  const jumpToUnsent = (nextIdx) => {
    if (!unsentMessages.length || !timelineRef.current) return;
    const n = unsentMessages.length;
    const idx = ((nextIdx % n) + n) % n;
    setUnsentCursor(idx);
    const mid = unsentMessages[idx].message.messageId;
    const el = timelineRef.current.querySelector(`[data-mid="${CSS.escape(mid)}"]`);
    if (el) {
      el.classList.remove('highlighted');
      void el.offsetWidth;
      el.classList.add('highlighted');
      el.scrollIntoView({ behavior: 'smooth', block: 'center' });
    }
  };

  // Open Lightbox with all media attachments in the thread (both local blobs & URL-only items)
  const openGalleryForAttachment = async (clickedAtt, customList = null) => {
    const sourceList = customList || (timeline?.mediaAtts || []).map((x) => x.att);
    revokeLightboxUrls();
    const built = [];
    let startIdx = 0;

    for (const att of sourceList) {
      if (!att) continue;
      const allowXma = Boolean(customList) && att.category === 'xma';
      if (!allowXma && att.category !== 'image' && att.category !== 'gif' && att.category !== 'video') continue;
      const fullKey = att.blobKey || att.previewBlobKey;
      let blob = null;
      let url = '';
      let mimeType = att.mimeType || '';
      let thumbUrl = '';

      if (fullKey) {
        const rec = await getMediaBlob(fullKey);
        if (rec?.blob) {
          blob = rec.blob;
          url = URL.createObjectURL(rec.blob);
          lightboxUrlsRef.current.push(url);
          mimeType = rec.mimeType || rec.blob.type || mimeType;
          thumbUrl = att.category !== 'video' ? url : '';
          if (att.category === 'video' && att.previewBlobKey) {
            const prev = await getMediaBlob(att.previewBlobKey);
            if (prev?.blob) {
              thumbUrl = URL.createObjectURL(prev.blob);
              lightboxUrlsRef.current.push(thumbUrl);
            }
          }
        }
      }

      if (!url) {
        const remoteUrl = getAttachmentFallbackUrl(att);
        if (!remoteUrl) continue;
        url = remoteUrl;
        thumbUrl =
          att.category === 'video'
            ? [att.previewUrl, att.imageUrl, att.previewUrlFallback].find((u) => typeof u === 'string' && /^https?:\/\//i.test(u)) || ''
            : remoteUrl;
      }

      if (clickedAtt && (att.id === clickedAtt.id || att.attachmentFbid === clickedAtt.attachmentFbid)) {
        startIdx = built.length;
      }
      built.push({
        id: att.id || `${att.messageId}_${att.attachmentFbid}`,
        blob,
        url,
        thumbUrl,
        mimeType,
        filename: att.filename || att.category,
        isVideo: att.category === 'video',
      });
    }

    if (built.length) {
      setLightbox({ open: true, items: built, idx: startIdx });
    }
  };

  const closeLightbox = useCallback(() => {
    setLightbox((prev) => ({ ...prev, open: false }));
  }, []);

  useEffect(() => {
    if (!lightbox.open) return;
    const onKey = (e) => {
      if (e.key === 'Escape') closeLightbox();
      else if (e.key === 'ArrowLeft') setLightbox((p) => ({ ...p, idx: Math.max(0, p.idx - 1) }));
      else if (e.key === 'ArrowRight') setLightbox((p) => ({ ...p, idx: Math.min(p.items.length - 1, p.idx + 1) }));
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [lightbox.open, closeLightbox]);

  useEffect(() => {
    const strip = filmstripRef.current;
    if (!lightbox.open || !strip) return;
    const activeThumb = strip.querySelector('.lb-thumb.active');
    if (!activeThumb) return;
    if (strip.scrollWidth <= strip.clientWidth) {
      strip.scrollLeft = 0;
      return;
    }
    const targetLeft = activeThumb.offsetLeft - strip.clientWidth / 2 + activeThumb.offsetWidth / 2;
    strip.scrollTo({ left: Math.max(0, targetLeft), behavior: 'smooth' });
  }, [lightbox.open, lightbox.idx]);

  useEffect(() => () => revokeLightboxUrls(), [revokeLightboxUrls]);

  // Close export popover on outside click or Escape
  useEffect(() => {
    if (!exportMenuOpen) return;
    const onDown = (e) => {
      if (exportMenuRef.current && !exportMenuRef.current.contains(e.target)) {
        setExportMenuOpen(false);
      }
    };
    const onKey = (e) => {
      if (e.key === 'Escape') setExportMenuOpen(false);
    };
    document.addEventListener('mousedown', onDown);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDown);
      document.removeEventListener('keydown', onKey);
    };
  }, [exportMenuOpen]);

  const handleToggleTheme = async () => {
    const nextTheme = isDarkNow ? 'light' : 'dark';
    const updated = await sendBg({ type: 'SAVE_SETTINGS', settings: { theme: nextTheme } });
    if (updated) setSettings(updated);
    applyTheme(nextTheme);
  };

  const handleFetchNow = async () => {
    if (syncing) return;
    setSyncing(true);
    await sendBg({ type: 'TRIGGER_AUTO_FETCH' });
    setTimeout(async () => {
      await refreshAll();
      setSyncing(false);
    }, 1500);
  };

  const handleExportJson = () => {
    if (!timeline) return;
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
        editHistory: getMeaningfulEditHistory(i.message),
        attachments: i.attachments.map((a) => ({
          category: a.category,
          filename: a.filename,
          filesize: a.filesize,
          actionUrl: a.actionUrl,
          url: getAttachmentFallbackUrl(a) || null,
          savedLocally: Boolean(a.blobKey),
        })),
      })),
    };
    const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
    const slug = cleanSlug(thread.name) || thread.threadKey;
    downloadBlob(blob, `metakit_${slug}_${fmtCompactDate()}.json`, 'application/json');
    setExportMenuOpen(false);
  };

  const handleExportHtml = async () => {
    if (!timeline || exportingHtml) return;
    setExportingHtml(true);
    setExportMenuOpen(false);
    try {
      const html = await buildConversationHtml({ thread: timeline.thread, items: timeline.items });
      const blob = new Blob([html], { type: 'text/html; charset=utf-8' });
      const slug = cleanSlug(timeline.thread.name) || timeline.thread.threadKey;
      downloadBlob(blob, `metakit_${slug}_${fmtCompactDate()}.html`, 'text/html');
    } finally {
      setExportingHtml(false);
    }
  };

  const handleBackupVault = async () => {
    if (backupBusy) return;
    setBackupBusy(true);
    setBackupStatus('Đang đóng gói sao lưu...');
    try {
      const { blob, ext, counts } = await exportVaultBackup({ includeMedia: !backupLightOnly });
      downloadBlob(blob, `metakit-backup-${fmtCompactDate()}.${ext}`, blob.type);
      setBackupStatus(`Đã xuất ${counts.messages} tin nhắn${counts.blobs ? `, ${counts.blobs} tệp media` : ''}.`);
    } catch (err) {
      setBackupStatus(`Lỗi sao lưu: ${err?.message || 'Không xác định'}`);
    } finally {
      setBackupBusy(false);
    }
  };

  const handleRestoreVaultFile = async (e) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file || backupBusy) return;
    setBackupBusy(true);
    setBackupStatus('Đang khôi phục & gộp dữ liệu...');
    try {
      const res = await importVaultBackup(file);
      await sendBg({ type: 'REFRESH_BADGE' });
      await refreshAll();
      setBackupStatus(`Đã gộp ${res.messages} tin nhắn, ${res.threads} hội thoại${res.blobs ? `, ${res.blobs} tệp media` : ''}.`);
    } catch (err) {
      setBackupStatus(`Lỗi khôi phục: ${err?.message || 'Tệp không hợp lệ'}`);
    } finally {
      setBackupBusy(false);
    }
  };

  const openSettingsModal = async () => {
    const s = await getSettings();
    setDraftSettings({ ...s });
    setSettingsOpen(true);
  };

  const saveDraftSettings = async () => {
    if (!draftSettings) return;
    const next = {
      ...draftSettings,
      autoFetchPages: Math.max(1, Math.min(20, Number(draftSettings.autoFetchPages) || 3)),
      maxFileSizeMB: Math.max(5, Number(draftSettings.maxFileSizeMB) || 50),
      maxStorageMB: Math.max(100, Number(draftSettings.maxStorageMB) || 500),
    };
    await sendBg({ type: 'SAVE_SETTINGS', settings: next });
    setSettingsOpen(false);
    refreshAll();
  };

  const thread = timeline?.thread;
  const platform = thread?.platform || 'facebook';
  const isE2ee = thread?.transportKey === 'WhatsApp';
  const threadUrl = thread ? buildMessengerThreadUrl(thread.threadKey, thread.transportKey, platform) : '';
  const threadPath = thread ? formatMessengerPath(thread.threadKey, thread.transportKey, platform) : '';

  const isGroup = useMemo(() => {
    if (!thread) return false;
    if (thread.threadType === 2 || thread.threadType === 16) return true;
    if (thread.threadType === 1) return false;
    const incomingSenders = new Set(
      (timeline?.items || [])
        .filter((x) => !x.message.isOutgoing && x.message.senderId && x.message.senderId !== '0')
        .map((x) => x.message.senderId)
    );
    return incomingSenders.size > 1;
  }, [thread, timeline?.items]);

  // Month-grouped media for right panel drill-down (supports both local blobs & URL-only items in Storage Saver Mode)
  const groupedMedia = useMemo(() => {
    const list = (timeline?.mediaAtts || []).filter(({ att }) => {
      const hasLocal = Boolean(att.category === 'video' ? (att.previewBlobKey || att.blobKey) : att.blobKey);
      const hasRemote = Boolean(getAttachmentFallbackUrl(att));
      if (!hasLocal && !hasRemote) return false;
      if (mediaSubFilter === 'image') return att.category === 'image' || att.category === 'gif';
      if (mediaSubFilter === 'video') return att.category === 'video';
      return true;
    });
    const map = new Map();
    for (const entry of list) {
      const h = formatMonthHeading(entry.message?.timestampMs || entry.att.timestampMs);
      if (!map.has(h)) map.set(h, []);
      map.get(h).push(entry);
    }
    return { groups: Array.from(map.entries()), flatAtts: list.map((x) => x.att) };
  }, [timeline?.mediaAtts, mediaSubFilter]);

  const currentLb = lightbox.items[lightbox.idx];

  return (
    <div className="fb-vault">
      {/* LEFT PANEL (360px): Thread List */}
      <aside className="fb-panel vault-left">
        <div className="left-head">
          <h1 className="left-title">Đoạn chat</h1>
          <div className="left-actions">
            <button
              className={`fb-icon-btn ${syncing ? 'spinning' : ''}`}
              onClick={handleFetchNow}
              disabled={syncing}
              data-tip="Tải thêm tin nhắn cũ"
              data-tip-pos="bottom"
              aria-label="Tải thêm tin nhắn cũ"
            >
              <RefreshCw size={17} strokeWidth={2} />
            </button>
            <button
              className="fb-icon-btn"
              onClick={handleToggleTheme}
              data-tip={isDarkNow ? 'Chuyển sang chế độ Sáng' : 'Chuyển sang chế độ Tối'}
              data-tip-pos="bottom"
              aria-label="Đổi giao diện"
            >
              {isDarkNow ? <Sun size={17} strokeWidth={2} /> : <Moon size={17} strokeWidth={2} />}
            </button>
            <button
              className="fb-icon-btn"
              onClick={openSettingsModal}
              data-tip="Cài đặt Metakit+"
              data-tip-pos="bottom-end"
              aria-label="Cài đặt"
            >
              <Settings size={17} strokeWidth={2} />
            </button>
          </div>
        </div>

        <div className="left-search-wrap">
          <div className="fb-search">
            <span className="fb-search-icon">
              <Search size={16} strokeWidth={2} />
            </span>
            <input
              type="search"
              value={threadSearch}
              onChange={(e) => setThreadSearch(e.target.value)}
              placeholder="Tìm kiếm trên Metakit+"
            />
          </div>
        </div>

        <div className="left-tabs-wrap">
          <div className="fb-pill-tabs">
            {[
              { id: 'all', label: 'Tất cả' },
              { id: 'unsent', label: 'Thu hồi' },
              { id: 'edited', label: 'Đã sửa' },
              { id: 'instagram', label: 'Instagram' },
            ].map((tab) => (
              <button
                key={tab.id}
                className={`fb-pill-tab ${threadFilter === tab.id ? 'active' : ''}`}
                onClick={() => setThreadFilter(tab.id)}
              >
                {tab.label}
              </button>
            ))}
          </div>
        </div>

        <div className="thread-list">
          {visibleThreads.length === 0 ? (
            <div className="fb-empty">
              <Search size={26} strokeWidth={1.75} className="empty-ic" />
              <div className="fb-empty-title">Không tìm thấy đoạn chat</div>
              <div className="fb-empty-sub">Mở Facebook, Messenger hoặc Instagram rồi bấm nút đồng bộ phía trên.</div>
            </div>
          ) : (
            visibleThreads.map((t) => {
              const isGroupThread = t.threadType === 2 || t.threadType === 16;
              const prefix = t.lastMessageOutgoing
                ? 'Bạn: '
                : (isGroupThread && t.lastSenderFirstName ? `${t.lastSenderFirstName}: ` : '');
              return (
                <div
                  key={t.threadKey}
                  className={`thread-row ${activeThreadKey === t.threadKey ? 'active' : ''} ${t.unsent > 0 ? 'has-unsent' : ''}`}
                  onClick={() => {
                    if (activeThreadKey === t.threadKey) return;
                    setActiveThreadKey(t.threadKey);
                    setOnlyUnsentInChat(false);
                    setChatSearch('');
                    setChatSearchOpen(false);
                    setRightView('main');
                  }}
                >
                  <Avatar
                    name={t.name}
                    avatarUrl={t.avatarUrl}
                    seedKey={t.threadKey}
                    platform={t.platform || 'facebook'}
                    showPlatformBadge
                    size={56}
                  />
                  <div className="thread-info">
                    <div className="thread-name">{t.name}</div>
                    <div className="thread-sub">
                      <span className={`thread-snippet ${t.lastMessageUnsent ? 'unsent-snip' : ''}`}>
                        {t.lastMessagePreview ? `${prefix}${t.lastMessagePreview}` : `${t.count} tin đã lưu`}
                      </span>
                      <span className="thread-dot-sep">·</span>
                      <span className="thread-time">{formatRelativeTime(t.latestMs)}</span>
                    </div>
                  </div>
                  {t.unsent > 0 && (
                    <span className="thread-badge" data-tip={`${t.unsent} tin đã thu hồi`}>
                      {t.unsent}
                    </span>
                  )}
                </div>
              );
            })
          )}
        </div>

        <div className="left-meta-bar">
          <span>{stats.unsentCount} thu hồi · {stats.totalMessages} tin · {formatBytes(stats.totalBlobBytes)}</span>
          <button className="popup-link-btn" style={{ fontSize: 12 }} onClick={refreshAll}>Làm mới</button>
        </div>
      </aside>

      {/* CENTER PANEL (flex: 1): Chronological Chat */}
      <main className="fb-panel vault-center">
        <header className="chat-header">
          <div className="chat-header-left">
            {thread ? (
              <>
                <Avatar
                  name={thread.name}
                  avatarUrl={thread.avatarUrl}
                  seedKey={thread.threadKey}
                  platform={platform}
                  size={40}
                />
                <div className="chat-header-info">
                  <div className="chat-header-name">{thread.name}</div>
                  <div className="chat-header-sub">
                    <span>{thread.totalCount} tin đã lưu · {thread.totalUnsentCount} đã thu hồi</span>
                    {platform === 'instagram' ? (
                      <span className="e2ee-pill ig-pill">
                        <Instagram size={11} strokeWidth={2.2} />
                        Instagram
                      </span>
                    ) : isE2ee ? (
                      <span className="e2ee-pill">
                        <Lock size={11} strokeWidth={2.2} />
                        Mã hóa đầu cuối
                      </span>
                    ) : null}
                  </div>
                </div>
              </>
            ) : (
              <div className="chat-header-info">
                <div className="chat-header-name">Chọn một cuộc trò chuyện</div>
                <div className="chat-header-sub">Tất cả tin nhắn &amp; media đã lưu cục bộ</div>
              </div>
            )}
          </div>

          <div className="chat-header-right">
            <button
              className={`fb-pill-tab ${onlyUnsentInChat ? 'active' : ''}`}
              onClick={() => setOnlyUnsentInChat((v) => !v)}
              data-tip="Chỉ hiện tin nhắn đã thu hồi"
              data-tip-pos="bottom"
            >
              Chỉ thu hồi
            </button>

            {unsentMessages.length > 0 && (
              <div className="unsent-jumper">
                <span>{unsentCursor + 1}/{unsentMessages.length}</span>
                <button
                  className="fb-icon-btn ghost sm"
                  onClick={() => jumpToUnsent(unsentCursor - 1)}
                  data-tip="Tin thu hồi trước"
                  data-tip-pos="bottom"
                >
                  <ChevronUp size={15} strokeWidth={2.2} />
                </button>
                <button
                  className="fb-icon-btn ghost sm"
                  onClick={() => jumpToUnsent(unsentCursor + 1)}
                  data-tip="Tin thu hồi tiếp"
                  data-tip-pos="bottom"
                >
                  <ChevronDown size={15} strokeWidth={2.2} />
                </button>
              </div>
            )}

            {thread && (
              <button
                className="fb-icon-btn ghost"
                onClick={() => chrome.tabs.create({ url: threadUrl })}
                data-tip={platform === 'instagram' ? 'Mở trên Instagram' : 'Mở trên Messenger'}
                data-tip-pos="bottom"
              >
                <ExternalLink size={17} strokeWidth={2} />
              </button>
            )}

            <button
              className={`fb-icon-btn accent-icon ${rightOpen ? 'active' : ''}`}
              onClick={() => setRightOpen((v) => !v)}
              data-tip="Thông tin về đoạn chat"
              data-tip-pos="bottom-end"
            >
              <Info size={19} strokeWidth={2.1} />
            </button>
          </div>
        </header>

        {chatSearchOpen && (
          <div className="chat-search-bar open">
            <div className="fb-search" style={{ flex: 1 }}>
              <span className="fb-search-icon"><Search size={16} strokeWidth={2} /></span>
              <input
                ref={chatSearchInputRef}
                type="search"
                value={chatSearch}
                onChange={(e) => setChatSearch(e.target.value)}
                placeholder="Tìm nội dung, tên tệp trong cuộc trò chuyện..."
              />
            </div>
            <button
              className="fb-icon-btn ghost sm"
              onClick={() => {
                setChatSearchOpen(false);
                setChatSearch('');
              }}
              data-tip="Đóng tìm kiếm"
            >
              <X size={16} strokeWidth={2} />
            </button>
          </div>
        )}

        <div
          className="chat-timeline"
          ref={timelineRef}
          onScroll={(e) => {
            const el = e.currentTarget;
            setShowScrollBottom(el.scrollHeight - el.scrollTop - el.clientHeight > 240);
          }}
        >
          {!timeline ? (
            <div className="fb-empty">
              <MessageCircle size={32} strokeWidth={1.6} className="empty-ic" />
              <div className="fb-empty-title">Chọn một đoạn chat để xem</div>
              <div className="fb-empty-sub">Toàn bộ tin nhắn, media và tin đã thu hồi từ Facebook &amp; Instagram sẽ hiển thị tại đây.</div>
            </div>
          ) : timeline.items.length === 0 ? (
            <div className="fb-empty">
              <RotateCcw size={26} strokeWidth={1.75} className="empty-ic" />
              <div className="fb-empty-title">
                {onlyUnsentInChat ? 'Chưa có tin thu hồi nào trong đoạn chat này' : 'Không có tin nhắn khớp bộ lọc'}
              </div>
            </div>
          ) : (
            timeline.items.map(({ message, attachments, sender }, i) => {
              const prev = i > 0 ? timeline.items[i - 1].message : null;
              const next = i < timeline.items.length - 1 ? timeline.items[i + 1].message : null;
              const prevGap = prev ? Math.abs((message.timestampMs || 0) - (prev.timestampMs || 0)) : Infinity;
              const nextGap = next ? Math.abs((next.timestampMs || 0) - (message.timestampMs || 0)) : Infinity;
              const showDivider = !prev || prevGap > 15 * 60_000;

              if (!message.isUnsent && !attachments.length && isSystemNoticeText(message.text)) {
                return (
                  <React.Fragment key={message.messageId}>
                    {showDivider && <div className="date-divider">{formatDividerDate(message.timestampMs)}</div>}
                    <div className="system-notice">
                      <Lock size={12} strokeWidth={2} />
                      <span>{message.text}</span>
                    </div>
                  </React.Fragment>
                );
              }

              const sameAsPrev =
                prev &&
                !isSystemNoticeText(prev.text) &&
                prev.senderId === message.senderId &&
                prev.isOutgoing === message.isOutgoing &&
                prevGap <= 3 * 60_000 &&
                !prev.isUnsent &&
                !message.isUnsent;
              const sameAsNext =
                next &&
                !isSystemNoticeText(next.text) &&
                next.senderId === message.senderId &&
                next.isOutgoing === message.isOutgoing &&
                nextGap <= 3 * 60_000 &&
                !next.isUnsent &&
                !message.isUnsent;

              const posClass =
                !sameAsPrev && sameAsNext ? 'pos-first' :
                sameAsPrev && sameAsNext ? 'pos-mid' :
                sameAsPrev && !sameAsNext ? 'pos-last' : 'pos-single';

              const visibleAtts = attachments.filter(isRenderableAttachment);
              const meaningfulEdits = getMeaningfulEditHistory(message);

              return (
                <React.Fragment key={message.messageId}>
                  {showDivider && <div className="date-divider">{formatDividerDate(message.timestampMs)}</div>}
                  <div
                    className={`msg-row ${message.isOutgoing ? 'outgoing' : 'incoming'} ${posClass} ${!sameAsPrev ? 'group-start' : ''} ${message.isUnsent ? 'is-unsent' : ''}`}
                    data-mid={message.messageId}
                  >
                    {!message.isOutgoing && (
                      <div className="msg-avatar-slot">
                        {!sameAsNext && (
                          <Avatar
                            name={isGroup ? (sender?.name || thread.name) : thread.name}
                            avatarUrl={isGroup ? (sender?.avatarUrl || '') : (thread.avatarUrl || sender?.avatarUrl || '')}
                            seedKey={isGroup ? (message.senderId || thread.threadKey) : thread.threadKey}
                            size={28}
                          />
                        )}
                      </div>
                    )}

                    <div className="msg-col">
                      {!message.isOutgoing && !sameAsPrev && isGroup && sender?.name && (
                        <div className="msg-sender-name">{sender.name}</div>
                      )}

                      {Boolean(message.isUnsent) && (
                        <div className="msg-unsent-caption">
                          <RotateCcw size={12} strokeWidth={2.2} />
                          <span>
                            {message.unsentTimestampMs
                              ? `Đã thu hồi lúc ${formatTimestamp(message.unsentTimestampMs)}`
                              : 'Đã thu hồi'}
                          </span>
                        </div>
                      )}

                      <div className="msg-bubble-line">
                        <div className="msg-bubble-wrap">
                          {message.text ? (
                            <div className="msg-bubble" title={formatTimestamp(message.timestampMs)}>
                              {message.text}
                            </div>
                          ) : !visibleAtts.length && message.isUnsent ? (
                            <div className="msg-bubble empty-unsent">
                              Tin nhắn đã thu hồi trước khi cài extension
                            </div>
                          ) : !visibleAtts.length ? (
                            <div className="msg-bubble empty-unsent">
                              Đã gửi một tệp đính kèm
                            </div>
                          ) : null}

                          {visibleAtts.length > 0 && (
                            <div className="msg-media-stack">
                              {visibleAtts.map((att) => (
                                <MessageAttachment
                                  key={att.id || `${att.messageId}_${att.attachmentFbid}`}
                                  att={att}
                                  onOpenMedia={(clicked, list) => openGalleryForAttachment(clicked, list)}
                                />
                              ))}
                            </div>
                          )}

                          {meaningfulEdits.length > 0 && (
                            <div className="msg-edit-note">
                              Trước khi sửa: {meaningfulEdits.map((e) => `"${e.text}"`).join(' → ')}
                            </div>
                          )}
                        </div>

                        <div className="msg-hover-actions">
                          {message.text && <CopyButton text={message.text} />}
                          <button
                            className="fb-icon-btn ghost sm"
                            data-tip="Xóa bản lưu"
                            onClick={async () => {
                              await sendBg({ type: 'DELETE_MESSAGE', messageId: message.messageId });
                              refreshAll();
                            }}
                          >
                            <Trash2 size={14} strokeWidth={2} />
                          </button>
                        </div>
                      </div>
                    </div>
                  </div>
                </React.Fragment>
              );
            })
          )}
        </div>

        <button
          className={`scroll-bottom-btn ${showScrollBottom ? 'show' : ''}`}
          data-tip="Xuống tin mới nhất"
          onClick={() => timelineRef.current?.scrollTo({ top: timelineRef.current.scrollHeight, behavior: 'smooth' })}
        >
          <ArrowDown size={17} strokeWidth={2.2} />
        </button>
      </main>

      {/* RIGHT PANEL (340px): Info + Drill-down Sub-Panels */}
      {rightOpen && thread && (
        <aside className="fb-panel vault-right">
          {rightView === 'main' && (
            <div className="right-scroll">
              <div className="right-profile">
                <Avatar
                  name={thread.name}
                  avatarUrl={thread.avatarUrl}
                  seedKey={thread.threadKey}
                  platform={platform}
                  size={80}
                />
                <div className="right-profile-name">{thread.name}</div>
                <div className="right-profile-sub">
                  {platform === 'instagram'
                    ? 'Đoạn chat Instagram Direct'
                    : isE2ee ? 'Được mã hóa đầu cuối' : 'Đoạn chat Messenger'}
                </div>

                <div className="right-quick-actions">
                  <button className="right-quick-item" onClick={() => chrome.tabs.create({ url: threadUrl })}>
                    <span className="fb-icon-btn">
                      {platform === 'instagram' ? <Instagram size={18} strokeWidth={2} /> : <MessageCircle size={18} strokeWidth={2} />}
                    </span>
                    <span>{platform === 'instagram' ? 'Mở IG' : 'Mở chat'}</span>
                  </button>
                  <button
                    className="right-quick-item"
                    onClick={() => {
                      setChatSearchOpen((v) => !v);
                      setTimeout(() => chatSearchInputRef.current?.focus(), 40);
                    }}
                  >
                    <span className="fb-icon-btn"><Search size={18} strokeWidth={2} /></span>
                    <span>Tìm kiếm</span>
                  </button>
                  <div className="export-menu-wrap" ref={exportMenuRef}>
                    <button
                      className="right-quick-item"
                      onClick={() => setExportMenuOpen((v) => !v)}
                      disabled={exportingHtml}
                    >
                      <span className="fb-icon-btn"><Share size={18} strokeWidth={2} /></span>
                      <span>{exportingHtml ? 'Đang xuất...' : 'Xuất chat'}</span>
                    </button>
                    {exportMenuOpen && (
                      <div className="export-popover" role="menu">
                        <button className="export-popover-item" onClick={handleExportHtml}>
                          <FileCode2 size={15} strokeWidth={2} />
                          <span>Xuất HTML (đọc offline)</span>
                        </button>
                        <button className="export-popover-item" onClick={handleExportJson}>
                          <FileJson size={15} strokeWidth={2} />
                          <span>Xuất JSON (dữ liệu thô)</span>
                        </button>
                      </div>
                    )}
                  </div>
                </div>
              </div>

              <button className="right-menu-row" onClick={() => setRightView('unsent')}>
                <span className="right-menu-left">
                  <RotateCcw size={18} strokeWidth={2} style={{ color: unsentMessages.length ? 'var(--fb-unsent-text)' : undefined }} />
                  <span>Tin đã thu hồi</span>
                </span>
                <span className="right-menu-right">
                  <span className="right-menu-count" style={{ color: unsentMessages.length ? 'var(--fb-unsent-text)' : undefined }}>
                    {unsentMessages.length}
                  </span>
                  <ChevronRight size={16} strokeWidth={2} />
                </span>
              </button>

              <button
                className="right-menu-row"
                onClick={() => {
                  setRightView('media');
                  setMediaTab('media');
                  setMediaSubFilter('all');
                }}
              >
                <span className="right-menu-left">
                  <ImageIcon size={18} strokeWidth={2} />
                  <span>File phương tiện &amp; liên kết</span>
                </span>
                <span className="right-menu-right">
                  <span className="right-menu-count">
                    {(groupedMedia.flatAtts.length + timeline.fileAtts.length + timeline.linkAtts.length) || ''}
                  </span>
                  <ChevronRight size={16} strokeWidth={2} />
                </span>
              </button>

              <button className="right-menu-row" onClick={() => setRightView('info')}>
                <span className="right-menu-left">
                  <Info size={18} strokeWidth={2} />
                  <span>Thông tin &amp; đường dẫn</span>
                </span>
                <ChevronRight size={16} strokeWidth={2} />
              </button>

              <button className="right-menu-row" onClick={() => setRightView('storage')}>
                <span className="right-menu-left">
                  <HardDrive size={18} strokeWidth={2} />
                  <span>Bộ nhớ cục bộ</span>
                </span>
                <span className="right-menu-right">
                  <span className="right-menu-count">{formatBytes(stats.totalBlobBytes || 0)}</span>
                  <ChevronRight size={16} strokeWidth={2} />
                </span>
              </button>
            </div>
          )}

          {rightView === 'media' && (
            <>
              <div className="right-subhead">
                <button className="fb-icon-btn ghost sm" onClick={() => setRightView('main')} data-tip="Quay lại" data-tip-pos="bottom">
                  <ArrowLeft size={18} strokeWidth={2} />
                </button>
                <div className="right-subhead-title">File phương tiện, file và liên kết</div>
              </div>

              <div className="fb-underline-tabs">
                {[
                  { id: 'media', label: 'File phương tiện' },
                  { id: 'files', label: 'File' },
                  { id: 'links', label: 'Liên kết' },
                ].map((t) => (
                  <button
                    key={t.id}
                    className={`fb-underline-tab ${mediaTab === t.id ? 'active' : ''}`}
                    onClick={() => setMediaTab(t.id)}
                  >
                    {t.label}
                  </button>
                ))}
              </div>

              <div className="right-subbody">
                {mediaTab === 'media' && (
                  <>
                    <div className="fb-pill-tabs">
                      {[
                        { id: 'all', label: 'Tất cả' },
                        { id: 'image', label: 'Ảnh' },
                        { id: 'video', label: 'Video' },
                      ].map((sf) => (
                        <button
                          key={sf.id}
                          className={`fb-pill-tab sm ${mediaSubFilter === sf.id ? 'active' : ''}`}
                          onClick={() => setMediaSubFilter(sf.id)}
                        >
                          {sf.label}
                        </button>
                      ))}
                    </div>

                    {groupedMedia.groups.length === 0 ? (
                      <div className="fb-empty compact">
                        <ImageIcon size={24} strokeWidth={1.75} className="empty-ic" />
                        <div className="fb-empty-sub">Chưa có ảnh hoặc video nào được lưu.</div>
                      </div>
                    ) : (
                      groupedMedia.groups.map(([heading, entries]) => (
                        <div key={heading}>
                          <div className="month-heading">{heading}</div>
                          <div className="media-grid-3">
                            {entries.map(({ att }) => (
                              <MediaGridTile
                                key={att.id || `${att.messageId}_${att.attachmentFbid}`}
                                att={att}
                                onClick={() => openGalleryForAttachment(att, groupedMedia.flatAtts)}
                              />
                            ))}
                          </div>
                        </div>
                      ))
                    )}
                  </>
                )}

                {mediaTab === 'files' && (
                  timeline.fileAtts.length === 0 ? (
                    <div className="fb-empty compact">
                      <FileText size={24} strokeWidth={1.75} className="empty-ic" />
                      <div className="fb-empty-sub">Chưa có tệp hoặc tin nhắn thoại nào.</div>
                    </div>
                  ) : (
                    <div className="right-list">
                      {timeline.fileAtts.map(({ att }) => {
                        const fallbackUrl = getAttachmentFallbackUrl(att);
                        return (
                          <button
                            key={att.id || `${att.messageId}_${att.attachmentFbid}`}
                            className="right-list-item"
                            onClick={async () => {
                              if (att.blobKey) {
                                const rec = await getMediaBlob(att.blobKey);
                                if (rec?.blob) {
                                  downloadBlob(rec.blob, att.filename, rec.mimeType);
                                  return;
                                }
                              }
                              if (fallbackUrl) {
                                window.open(fallbackUrl, '_blank', 'noopener,noreferrer');
                              }
                            }}
                          >
                            {att.category === 'audio' ? <Mic size={17} strokeWidth={2} /> : <FileText size={17} strokeWidth={2} />}
                            <div className="right-item-text">
                              <div className="right-item-title">{att.filename || (att.category === 'audio' ? 'Tin nhắn thoại' : 'Tệp đính kèm')}</div>
                              <div className="right-item-sub">
                                {att.filesize ? formatBytes(att.filesize) : (att.mimeType || 'File')}
                                {!att.blobKey && fallbackUrl ? ' · URL gốc' : ''}
                              </div>
                            </div>
                            {att.blobKey ? <Download size={15} strokeWidth={2} /> : fallbackUrl ? <ExternalLink size={15} strokeWidth={2} /> : null}
                          </button>
                        );
                      })}
                    </div>
                  )
                )}

                {mediaTab === 'links' && (
                  timeline.linkAtts.length === 0 ? (
                    <div className="fb-empty compact">
                      <Link2 size={24} strokeWidth={1.75} className="empty-ic" />
                      <div className="fb-empty-sub">Chưa có liên kết nào được chia sẻ.</div>
                    </div>
                  ) : (
                    <div className="right-list">
                      {timeline.linkAtts.map(({ att }) => (
                        <button
                          key={att.id || `${att.messageId}_${att.attachmentFbid}`}
                          className="right-list-item"
                          onClick={() => att.actionUrl && /^https?:\/\//i.test(att.actionUrl) && window.open(att.actionUrl, '_blank', 'noopener,noreferrer')}
                        >
                          <Link2 size={16} strokeWidth={2} />
                          <div className="right-item-text">
                            <div className="right-item-title">{att.titleText || att.actionUrl}</div>
                            <div className="right-item-sub">{att.actionUrl || att.subtitleText || ''}</div>
                          </div>
                        </button>
                      ))}
                    </div>
                  )
                )}
              </div>
            </>
          )}

          {rightView === 'unsent' && (
            <>
              <div className="right-subhead">
                <button className="fb-icon-btn ghost sm" onClick={() => setRightView('main')} data-tip="Quay lại" data-tip-pos="bottom">
                  <ArrowLeft size={18} strokeWidth={2} />
                </button>
                <div className="right-subhead-title">Tin đã thu hồi ({unsentMessages.length})</div>
              </div>
              <div className="right-subbody">
                {unsentMessages.length === 0 ? (
                  <div className="fb-empty compact">
                    <RotateCcw size={24} strokeWidth={1.75} className="empty-ic" />
                    <div className="fb-empty-sub">Chưa có tin thu hồi nào trong đoạn chat này.</div>
                  </div>
                ) : (
                  <div className="right-list">
                    {[...unsentMessages].reverse().map((u) => (
                      <button
                        key={u.message.messageId}
                        className="right-list-item"
                        onClick={() => {
                          const el = timelineRef.current?.querySelector(`[data-mid="${CSS.escape(u.message.messageId)}"]`);
                          if (el) {
                            el.classList.remove('highlighted');
                            void el.offsetWidth;
                            el.classList.add('highlighted');
                            el.scrollIntoView({ behavior: 'smooth', block: 'center' });
                          }
                        }}
                      >
                        <RotateCcw size={15} strokeWidth={2.2} style={{ color: 'var(--fb-unsent-text)' }} />
                        <div className="right-item-text">
                          <div className="right-item-title">
                            {u.message.text || (u.attachments.length ? `[${u.attachments[0].category.toUpperCase()}]` : '(Thu hồi trước khi cài)')}
                          </div>
                          <div className="right-item-sub">
                            {u.message.isOutgoing ? 'Bạn' : (u.sender?.name || 'Thành viên')} · {formatRelativeTime(u.message.unsentTimestampMs || u.message.timestampMs)}
                          </div>
                        </div>
                      </button>
                    ))}
                  </div>
                )}
              </div>
            </>
          )}

          {rightView === 'info' && (
            <>
              <div className="right-subhead">
                <button className="fb-icon-btn ghost sm" onClick={() => setRightView('main')} data-tip="Quay lại" data-tip-pos="bottom">
                  <ArrowLeft size={18} strokeWidth={2} />
                </button>
                <div className="right-subhead-title">Thông tin &amp; đường dẫn</div>
              </div>
              <div className="right-subbody">
                {[
                  ['Nền tảng', platform === 'instagram' ? 'Instagram Direct' : 'Facebook Messenger'],
                  ['Bảo mật', isE2ee ? 'Mã hóa đầu cuối (E2EE)' : 'Tiêu chuẩn (Cloud)'],
                  ['Đường dẫn', threadPath],
                  ['Thống kê', `${thread.totalCount} tin nhắn · ${thread.totalUnsentCount} tin thu hồi · ${timeline.mediaAtts.length} media`],
                ].map(([label, val]) => (
                  <div key={label} className="info-card">
                    <div className="info-card-label">{label}</div>
                    <div className="info-card-val">{val}</div>
                  </div>
                ))}
                <div style={{ display: 'flex', gap: 8, marginTop: 4 }}>
                  <CopyButton text={threadUrl} label="Chép link" />
                  <button className="fb-btn primary sm" style={{ flex: 1 }} onClick={() => chrome.tabs.create({ url: threadUrl })}>
                    <ExternalLink size={14} strokeWidth={2} />
                    <span>Mở gốc</span>
                  </button>
                </div>
              </div>
            </>
          )}

          {rightView === 'storage' && (
            <>
              <div className="right-subhead">
                <button className="fb-icon-btn ghost sm" onClick={() => setRightView('main')} data-tip="Quay lại" data-tip-pos="bottom">
                  <ArrowLeft size={18} strokeWidth={2} />
                </button>
                <div className="right-subhead-title">Bộ nhớ cục bộ</div>
              </div>
              <div className="right-subbody">
                <div className="right-item-sub">
                  Đang dùng {formatBytes(stats.totalBlobBytes || 0)} / {settings?.maxStorageMB || 500} MB ({stats.blobCount || 0} tệp media)
                </div>
                <div className="popup-quota-track">
                  <div
                    className="popup-quota-fill"
                    style={{
                      width: `${Math.min(100, Math.round(((stats.totalBlobBytes || 0) / ((settings?.maxStorageMB || 500) * 1024 * 1024)) * 100))}%`,
                    }}
                  />
                </div>
                <button
                  className="fb-btn sm"
                  onClick={async () => {
                    await sendBg({ type: 'PRUNE_CACHE' });
                    refreshAll();
                  }}
                >
                  Dọn cache tin thường (giữ tin thu hồi)
                </button>

                <div className="backup-card">
                  <div className="backup-card-title">Sao lưu &amp; Khôi phục Vault</div>
                  <label className="backup-check">
                    <input
                      type="checkbox"
                      checked={backupLightOnly}
                      onChange={(e) => setBackupLightOnly(e.target.checked)}
                    />
                    <span>Chỉ sao lưu văn bản &amp; cài đặt (nhẹ, không kèm media)</span>
                  </label>
                  <div className="backup-actions">
                    <button className="fb-btn sm primary" style={{ flex: 1 }} onClick={handleBackupVault} disabled={backupBusy}>
                      <Download size={14} strokeWidth={2.2} />
                      <span>{backupLightOnly ? 'Sao lưu .json' : 'Sao lưu .zip'}</span>
                    </button>
                    <button
                      className="fb-btn sm"
                      style={{ flex: 1 }}
                      onClick={() => restoreInputRef.current?.click()}
                      disabled={backupBusy}
                    >
                      <Upload size={14} strokeWidth={2.2} />
                      <span>Khôi phục</span>
                    </button>
                  </div>
                  {backupStatus && <div className="backup-status">{backupStatus}</div>}
                </div>
                <input
                  ref={restoreInputRef}
                  type="file"
                  accept=".zip,.json,application/zip,application/json"
                  style={{ display: 'none' }}
                  onChange={handleRestoreVaultFile}
                />
              </div>
            </>
          )}
        </aside>
      )}

      {/* SETTINGS MODAL */}
      {settingsOpen && draftSettings && (
        <div className="fb-modal-backdrop open" onClick={(e) => e.target === e.currentTarget && setSettingsOpen(false)}>
          <div className="fb-modal">
            <div className="fb-modal-head">
              <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                <h3>Cài đặt Metakit+</h3>
                {typeof chrome !== 'undefined' && chrome.runtime?.getManifest?.()?.version && (
                  <span className="popup-ver">v{chrome.runtime.getManifest().version}</span>
                )}
              </div>
              <button className="fb-icon-btn sm" onClick={() => setSettingsOpen(false)} aria-label="Đóng">
                <X size={16} strokeWidth={2.2} />
              </button>
            </div>
            <div className="fb-modal-body">
              <div className="setting-row">
                <span>Giao diện (Theme)</span>
                <select
                  value={draftSettings.theme || 'system'}
                  onChange={(e) => setDraftSettings({ ...draftSettings, theme: e.target.value })}
                >
                  <option value="system">Theo hệ thống</option>
                  <option value="dark">Tối (Dark)</option>
                  <option value="light">Sáng (Light)</option>
                </select>
              </div>

              {[
                ['enabled', 'Tự động lưu tin nhắn & media (Facebook & Instagram)'],
                ['showInlineRecovered', 'Hiện nội dung gốc ngay trong bong bóng thu hồi'],
                ['showMediaDownloadButtons', 'Hiện nút tải ảnh, video, story, voice'],
                ['notifyBadge', 'Hiện số đếm tin thu hồi trên icon'],
                ['autoFetchEnabled', 'Tự động tải thêm tin cũ khi mở chat'],
              ].map(([key, label]) => (
                <div key={key} className="setting-row">
                  <span>{label}</span>
                  <label className="fb-switch">
                    <input
                      type="checkbox"
                      checked={Boolean(draftSettings[key])}
                      onChange={(e) => setDraftSettings({ ...draftSettings, [key]: e.target.checked })}
                    />
                    <span className="fb-slider" />
                  </label>
                </div>
              ))}

              <div className="setting-group-label">Quyền riêng tư (Mặc định tắt)</div>
              {[
                ['blockSeen', 'Chặn trạng thái Đã xem (Messenger & Instagram)'],
                ['blockTyping', 'Ẩn trạng thái Đang nhập...'],
                ['anonymousStory', 'Xem Story ẩn danh (Facebook & Instagram)'],
                ['privacyBlur', 'Làm mờ riêng tư — Privacy Blur (phím tắt Alt+B)'],
              ].map(([key, label]) => (
                <div key={key} className="setting-row">
                  <span>{label}</span>
                  <label className="fb-switch">
                    <input
                      type="checkbox"
                      checked={Boolean(draftSettings[key])}
                      onChange={(e) => setDraftSettings({ ...draftSettings, [key]: e.target.checked })}
                    />
                    <span className="fb-slider" />
                  </label>
                </div>
              ))}

              <div className="setting-row">
                <span>Số trang tải trước mỗi đoạn chat</span>
                <input
                  type="number"
                  min={1}
                  max={20}
                  value={draftSettings.autoFetchPages || 3}
                  onChange={(e) => setDraftSettings({ ...draftSettings, autoFetchPages: e.target.value })}
                />
              </div>

              <div className="setting-group-label">Loại media tự động tải cục bộ</div>
              {[
                ['saveImages', 'Ảnh (Images)'],
                ['saveGifs', 'Ảnh động (GIF)'],
                ['saveStickers', 'Nhãn dán (Sticker)'],
                ['saveVideos', 'Video'],
                ['saveAudio', 'Audio / Tin nhắn thoại'],
                ['saveFiles', 'Tệp đính kèm (PDF, ZIP, DOC...)'],
                ['saveXmaThumbnails', 'Ảnh xem trước liên kết (XMA)'],
              ].map(([key, label]) => (
                <div key={key} className="setting-row">
                  <span>{label}</span>
                  <label className="fb-switch">
                    <input
                      type="checkbox"
                      checked={Boolean(draftSettings[key])}
                      onChange={(e) => setDraftSettings({ ...draftSettings, [key]: e.target.checked })}
                    />
                    <span className="fb-slider" />
                  </label>
                </div>
              ))}

              <div className="setting-group-label">Bộ nhớ &amp; Giới hạn</div>
              <div className="setting-row">
                <div>
                  <div>Chế độ tiết kiệm dung lượng</div>
                  <div className="setting-sub">
                    Tin thường chỉ lưu URL; tự tải file ngay khi bị thu hồi &amp; tự dọn media E2EE cũ hơn 24 giờ
                  </div>
                </div>
                <label className="fb-switch">
                  <input
                    type="checkbox"
                    checked={Boolean(draftSettings.storageSaverMode)}
                    onChange={(e) => setDraftSettings({ ...draftSettings, storageSaverMode: e.target.checked })}
                  />
                  <span className="fb-slider" />
                </label>
              </div>
              <div className="setting-row">
                <span>Giới hạn mỗi tệp (MB)</span>
                <input
                  type="number"
                  min={5}
                  max={500}
                  step={5}
                  value={draftSettings.maxFileSizeMB || 50}
                  onChange={(e) => setDraftSettings({ ...draftSettings, maxFileSizeMB: e.target.value })}
                />
              </div>
              <div className="setting-row">
                <span>Giới hạn tổng cache (MB)</span>
                <input
                  type="number"
                  min={100}
                  max={5000}
                  step={50}
                  value={draftSettings.maxStorageMB || 500}
                  onChange={(e) => setDraftSettings({ ...draftSettings, maxStorageMB: e.target.value })}
                />
              </div>
            </div>

            <div className="fb-modal-foot">
              <div className="fb-modal-foot-secondary">
                <button
                  className="fb-btn"
                  style={{ flex: 1 }}
                  onClick={async () => {
                    await sendBg({ type: 'PRUNE_CACHE' });
                    refreshAll();
                  }}
                >
                  Dọn cache tin thường (giữ tin thu hồi)
                </button>
                <button
                  className="fb-btn danger"
                  onClick={async () => {
                    if (!confirm('Xóa toàn bộ tin nhắn và media đã lưu? Hành động này không thể hoàn tác.')) return;
                    await sendBg({ type: 'CLEAR_ALL' });
                    setSettingsOpen(false);
                    refreshAll();
                  }}
                >
                  Xóa toàn bộ
                </button>
              </div>
              <button className="fb-btn primary" style={{ width: '100%' }} onClick={saveDraftSettings}>
                Lưu cài đặt
              </button>
            </div>
          </div>
        </div>
      )}

      {/* FULLSCREEN AMBIENT-BLUR FILMSTRIP LIGHTBOX (Zero Left Clip!) */}
      <div className={`fb-lightbox ${lightbox.open ? 'open' : ''}`}>
        <div
          className="lb-ambient"
          style={{
            backgroundImage: currentLb && (currentLb.thumbUrl || !currentLb.isVideo)
              ? `url("${currentLb.thumbUrl || currentLb.url}")`
              : 'none',
          }}
        />
        <div className="lb-bar">
          <div className="lb-bar-left">
            <button
              className="lb-circle-btn"
              onClick={closeLightbox}
              data-tip="Đóng (Esc)"
              data-tip-pos="bottom-start"
              aria-label="Đóng"
            >
              <X size={20} strokeWidth={2.2} />
            </button>
          </div>
          <div className="lb-bar-right">
            <button
              className="lb-circle-btn"
              onClick={() => {
                if (currentLb?.blob) {
                  downloadBlob(currentLb.blob, currentLb.filename, currentLb.mimeType, thread?.name || 'metakit');
                } else if (currentLb?.url && /^https?:\/\//i.test(currentLb.url)) {
                  window.open(currentLb.url, '_blank', 'noopener,noreferrer');
                }
              }}
              data-tip={currentLb?.blob ? 'Tải xuống' : 'Mở URL gốc'}
              data-tip-pos="bottom-end"
              aria-label={currentLb?.blob ? 'Tải xuống' : 'Mở URL gốc'}
            >
              {currentLb?.blob ? <Download size={19} strokeWidth={2.2} /> : <ExternalLink size={19} strokeWidth={2.2} />}
            </button>
          </div>
        </div>

        <div className="lb-stage" onClick={(e) => e.target === e.currentTarget && closeLightbox()}>
          <button
            className="lb-nav prev"
            disabled={lightbox.idx <= 0}
            onClick={() => setLightbox((p) => ({ ...p, idx: Math.max(0, p.idx - 1) }))}
            aria-label="Trước"
          >
            <ChevronLeft size={24} strokeWidth={2.2} />
          </button>

          <div className="lb-content">
            {currentLb && (
              currentLb.isVideo ? (
                <video key={currentLb.url} src={currentLb.url} controls autoPlay />
              ) : (
                <img key={currentLb.url} src={currentLb.url} alt={currentLb.filename || ''} />
              )
            )}
          </div>

          <button
            className="lb-nav next"
            disabled={lightbox.idx >= lightbox.items.length - 1}
            onClick={() => setLightbox((p) => ({ ...p, idx: Math.min(p.items.length - 1, p.idx + 1) }))}
            aria-label="Tiếp"
          >
            <ChevronRight size={24} strokeWidth={2.2} />
          </button>
        </div>

        {lightbox.items.length > 1 && (
          <div className="lb-filmstrip" ref={filmstripRef}>
            {lightbox.items.map((item, idx) => (
              <button
                key={item.id || idx}
                className={`lb-thumb ${idx === lightbox.idx ? 'active' : ''}`}
                onClick={() => setLightbox((p) => ({ ...p, idx }))}
              >
                {item.isVideo && !item.thumbUrl ? (
                  <video src={item.url} muted />
                ) : (
                  <img src={item.thumbUrl || item.url} alt="" />
                )}
              </button>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
