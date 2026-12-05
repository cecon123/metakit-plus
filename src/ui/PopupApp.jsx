import React, { useState, useEffect, useCallback } from 'react';
import {
  RefreshCw,
  Maximize2,
  RotateCcw,
  ArrowUpRight,
  Image as ImageIcon,
  Film,
  Mic,
  FileText,
  Link2,
  Smile,
  HardDrive,
  Search,
  EyeOff,
  MessageSquareOff,
  CircleDashed,
  Shield,
} from 'lucide-react';
import {
  buildMessengerThreadUrl,
  formatBreadcrumb,
  formatBytes,
  formatDuration,
  formatMessengerPath,
  formatRelativeTime,
  getAttachmentFallbackUrl,
  isRenderableAttachment,
} from '../shared/constants.js';
import { getMediaBlob, getSettings, getStats, queryMessages } from '../shared/db.js';
import { Avatar } from './components/Avatar.jsx';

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

function AttachmentSnippet({ atts }) {
  if (!atts?.length) return null;
  const first = atts[0];
  const cat = first.category || 'file';
  const Icon =
    cat === 'image' || cat === 'gif' ? ImageIcon :
    cat === 'video' ? Film :
    cat === 'audio' ? Mic :
    cat === 'sticker' ? Smile :
    cat === 'xma' ? Link2 : FileText;

  const label =
    cat === 'image' ? (atts.length > 1 ? `${atts.length} ảnh` : 'Ảnh') :
    cat === 'gif' ? 'GIF' :
    cat === 'video' ? (first.playableDurationMs ? `Video · ${formatDuration(first.playableDurationMs)}` : 'Video') :
    cat === 'audio' ? (first.playableDurationMs ? `Ghi âm · ${formatDuration(first.playableDurationMs)}` : 'Ghi âm') :
    cat === 'sticker' ? 'Nhãn dán' :
    cat === 'xma' ? (first.titleText || 'Liên kết') :
    (first.filename || 'Tệp đính kèm');

  return (
    <span className="popup-att-inline">
      <Icon size={13} strokeWidth={2} />
      <span>{label}</span>
    </span>
  );
}

function MediaThumb({ attachments }) {
  const [url, setUrl] = useState('');
  const [remoteFailed, setRemoteFailed] = useState(false);

  const visualAtt = attachments?.find((a) => a.blobKey && (a.category === 'image' || a.category === 'gif' || a.category === 'sticker')) ||
    attachments?.find((a) => a.previewBlobKey) ||
    attachments?.find((a) => (a.category === 'image' || a.category === 'gif' || a.category === 'sticker' || a.category === 'video' || a.category === 'xma') && getAttachmentFallbackUrl(a));
  const blobKey = visualAtt ? (visualAtt.category === 'video' ? visualAtt.previewBlobKey : visualAtt.blobKey) : '';
  const fallbackImg = visualAtt && !blobKey
    ? (visualAtt.category === 'video' || visualAtt.category === 'xma'
      ? [visualAtt.previewUrl, visualAtt.imageUrl, visualAtt.previewUrlFallback].find((u) => typeof u === 'string' && /^https?:\/\//i.test(u)) || ''
      : getAttachmentFallbackUrl(visualAtt))
    : '';

  useEffect(() => {
    setRemoteFailed(false);
    if (!blobKey) {
      setUrl('');
      return;
    }
    let alive = true;
    let objUrl = '';
    getMediaBlob(blobKey).then((rec) => {
      if (alive && rec?.blob) {
        objUrl = URL.createObjectURL(rec.blob);
        setUrl(objUrl);
      }
    }).catch(() => {});
    return () => {
      alive = false;
      if (objUrl) {
        try { URL.revokeObjectURL(objUrl); } catch {}
      }
    };
  }, [blobKey, fallbackImg]);

  const src = url || (!remoteFailed ? fallbackImg : '');
  if (!src) return null;
  return (
    <img
      className="popup-thumb"
      src={src}
      alt=""
      onError={() => { if (!url) setRemoteFailed(true); }}
    />
  );
}

export function PopupApp() {
  const [mode, setMode] = useState('unsent'); // 'unsent' | 'recent'
  const [search, setSearch] = useState('');
  const [settings, setSettings] = useState({ enabled: true, theme: 'system', maxStorageMB: 500 });
  const [stats, setStats] = useState({ unsentCount: 0, totalMessages: 0, blobCount: 0, totalBlobBytes: 0 });
  const [items, setItems] = useState([]);
  const [threadMap, setThreadMap] = useState(new Map());
  const [syncing, setSyncing] = useState(false);
  const [pruning, setPruning] = useState(false);

  const loadData = useCallback(async () => {
    const [s, st, res] = await Promise.all([
      getSettings(),
      getStats(),
      queryMessages({ onlyUnsent: mode === 'unsent', search, limit: 20 }),
    ]);
    applyTheme(s.theme);
    setSettings(s);
    setStats(st);
    setItems(res.items || []);
    setThreadMap(new Map((res.threads || []).map((t) => [t.threadKey, t])));
  }, [mode, search]);

  useEffect(() => {
    loadData();
  }, [loadData]);

  const handleToggle = async (e) => {
    const enabled = e.target.checked;
    setSettings((prev) => ({ ...prev, enabled }));
    await sendBg({ type: 'SAVE_SETTINGS', settings: { enabled } });
  };

  const togglePrivacyFlag = async (key) => {
    const next = !settings[key];
    setSettings((prev) => ({ ...prev, [key]: next }));
    await sendBg({ type: 'SAVE_SETTINGS', settings: { [key]: next } });
  };

  const handleSync = async () => {
    if (syncing) return;
    setSyncing(true);
    await sendBg({ type: 'TRIGGER_AUTO_FETCH' });
    setTimeout(async () => {
      await loadData();
      setSyncing(false);
    }, 1200);
  };

  const handlePrune = async () => {
    if (pruning) return;
    setPruning(true);
    await sendBg({ type: 'PRUNE_CACHE' });
    await loadData();
    setPruning(false);
  };

  const openVault = (hash = '') => {
    chrome.tabs.create({ url: chrome.runtime.getURL(`src/ui/vault.html${hash}`) });
  };

  const brandIconUrl = typeof chrome !== 'undefined' && chrome.runtime?.getURL
    ? chrome.runtime.getURL('src/icons/icon48.png')
    : '../icons/icon48.png';
  const appVersion = typeof chrome !== 'undefined' && chrome.runtime?.getManifest
    ? chrome.runtime.getManifest()?.version || ''
    : '';

  return (
    <div className="popup-shell">
      {/* Clean Minimal Header */}
      <header className="popup-head">
        <div className="popup-brand-row">
          <img className="popup-logo" src={brandIconUrl} alt="Metakit+" width={24} height={24} />
          <div className="popup-brand-text">
            <h1 className="popup-title">Metakit+</h1>
            {appVersion && <span className="popup-ver">v{appVersion}</span>}
            <span className={`popup-live-dot ${settings.enabled ? 'on' : 'off'}`} />
          </div>
        </div>

        <div className="popup-head-actions">
          <button
            className={`fb-icon-btn ghost sm-32 ${syncing ? 'spinning' : ''}`}
            onClick={handleSync}
            disabled={syncing}
            data-tip="Đồng bộ tin cũ"
            data-tip-pos="bottom"
            aria-label="Đồng bộ tin cũ"
          >
            <RefreshCw size={16} strokeWidth={2} />
          </button>
          <button
            className="fb-icon-btn ghost sm-32"
            onClick={() => openVault()}
            data-tip="Mở Vault"
            data-tip-pos="bottom"
            aria-label="Mở Vault"
          >
            <Maximize2 size={16} strokeWidth={2} />
          </button>
          <label className="fb-switch sm" data-tip={settings.enabled ? 'Đang tự động lưu' : 'Đã tạm dừng'} data-tip-pos="bottom-end">
            <input type="checkbox" checked={Boolean(settings.enabled)} onChange={handleToggle} />
            <span className="fb-slider" />
          </label>
        </div>
      </header>

      {/* Compact 1-row Privacy Quick Toggles */}
      <div className="popup-privacy-strip">
        {[
          { key: 'blockSeen', label: 'Seen', tip: 'Chặn Đã xem (FB & IG)', pos: 'bottom-start', Icon: EyeOff },
          { key: 'blockTyping', label: 'Typing', tip: 'Ẩn Đang nhập...', pos: 'bottom', Icon: MessageSquareOff },
          { key: 'anonymousStory', label: 'Story', tip: 'Xem Story ẩn danh', pos: 'bottom', Icon: CircleDashed },
          { key: 'privacyBlur', label: 'Blur', tip: 'Làm mờ chat (Alt+B)', pos: 'bottom-end', Icon: Shield },
        ].map(({ key, label, tip, pos, Icon }) => {
          const active = Boolean(settings[key]);
          return (
            <button
              key={key}
              type="button"
              className={`privacy-pill ${active ? 'active' : ''}`}
              onClick={() => togglePrivacyFlag(key)}
              data-tip={tip}
              data-tip-pos={pos}
              aria-pressed={active}
            >
              <Icon size={13} strokeWidth={2.1} />
              <span>{label}</span>
            </button>
          );
        })}
      </div>

      {/* Clean Search + Segmented Tabs */}
      <div className="popup-toolbar">
        <div className="fb-pill-tabs">
          <button
            className={`fb-pill-tab sm ${mode === 'unsent' ? 'active' : ''}`}
            onClick={() => setMode('unsent')}
          >
            <span>Đã thu hồi</span>
            {stats.unsentCount > 0 && <span className="tab-count">{stats.unsentCount}</span>}
          </button>
          <button
            className={`fb-pill-tab sm ${mode === 'recent' ? 'active' : ''}`}
            onClick={() => setMode('recent')}
          >
            Gần đây
          </button>
        </div>

        <div className="popup-mini-search">
          <Search size={14} strokeWidth={2} className="popup-mini-search-ic" />
          <input
            type="search"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Lọc nhanh..."
            aria-label="Lọc tin nhắn"
          />
        </div>
      </div>

      {/* Breathable Messenger-style List */}
      <div className="popup-list">
        {items.length === 0 ? (
          <div className="fb-empty compact">
            {search.trim() ? (
              <>
                <Search size={24} strokeWidth={1.75} className="empty-ic" />
                <div className="fb-empty-title">Không tìm thấy kết quả</div>
                <div className="fb-empty-sub">
                  Không có tin nhắn khớp với &ldquo;{search.trim()}&rdquo;.
                </div>
                <button className="fb-btn sm" style={{ marginTop: 4 }} onClick={() => setSearch('')}>
                  Xóa bộ lọc
                </button>
              </>
            ) : (
              <>
                <RotateCcw size={24} strokeWidth={1.75} className="empty-ic" />
                <div className="fb-empty-title">
                  {mode === 'unsent' ? 'Chưa có tin thu hồi' : 'Chưa có tin nhắn đã lưu'}
                </div>
                <div className="fb-empty-sub">
                  Mở Facebook, Messenger hoặc Instagram để tự động đồng bộ.
                </div>
              </>
            )}
          </div>
        ) : (
          items.map(({ message, attachments, sender, thread }) => {
            const tMeta = threadMap.get(message.threadKey);
            const threadName = thread?.name || tMeta?.name || sender?.name || `Đoạn chat ${message.threadKey.slice(-6)}`;
            const senderName = sender?.name || (message.isOutgoing ? 'Bạn' : `ID ${message.senderId.slice(-6)}`);
            const platform = message.platform || thread?.platform || tMeta?.platform || 'facebook';
            const isE2ee = message.transportKey === 'WhatsApp' || tMeta?.transportKey === 'WhatsApp';
            const transport = isE2ee ? 'WhatsApp' : 'FBBroker';
            const avatarUrl = thread?.avatarUrl || tMeta?.avatarUrl || sender?.avatarUrl || '';
            const threadUrl = buildMessengerThreadUrl(message.threadKey, transport, platform);
            const pathLabel = formatMessengerPath(message.threadKey, transport, platform);
            const visibleAtts = (attachments || []).filter(isRenderableAttachment);

            return (
              <div
                key={message.messageId}
                className="popup-row"
                onClick={() => openVault(`#thread=${encodeURIComponent(message.threadKey)}&msg=${encodeURIComponent(message.messageId)}`)}
              >
                <Avatar
                  name={threadName}
                  avatarUrl={avatarUrl}
                  seedKey={message.threadKey || message.senderId}
                  platform={platform}
                  showPlatformBadge
                  size={44}
                />

                <div className="popup-row-body">
                  <div className="popup-row-top">
                    <span className="popup-breadcrumb">
                      {formatBreadcrumb(threadName, senderName, message.isOutgoing)}
                    </span>
                    <span className="popup-time">
                      {formatRelativeTime(message.unsentTimestampMs || message.timestampMs)}
                    </span>
                  </div>

                  <div className="popup-row-mid">
                    <div className={`popup-snippet ${message.text ? 'has-text' : ''}`}>
                      {Boolean(message.isUnsent) && (
                        <RotateCcw size={12} strokeWidth={2.2} className="unsent-ic" />
                      )}
                      {message.text ? (
                        <span className="ellipsis">{message.text}</span>
                      ) : visibleAtts.length ? (
                        <AttachmentSnippet atts={visibleAtts} />
                      ) : (
                        <span className="ellipsis">Thu hồi trước khi cài extension</span>
                      )}
                    </div>
                    <MediaThumb attachments={visibleAtts} />
                  </div>

                  <div className="popup-path-bar">
                    <span className="popup-path" title={threadUrl}>{pathLabel}</span>
                    <button
                      className="popup-jump-btn"
                      onClick={(e) => {
                        e.stopPropagation();
                        chrome.tabs.create({ url: threadUrl });
                      }}
                    >
                      <span>{platform === 'instagram' ? 'Mở IG' : 'Mở chat'}</span>
                      <ArrowUpRight size={12} strokeWidth={2.2} />
                    </button>
                  </div>
                </div>
              </div>
            );
          })
        )}
      </div>

      {/* Whisper-quiet Footer */}
      <footer className="popup-foot">
        <div className="popup-foot-storage">
          <HardDrive size={13} strokeWidth={2} />
          <span className="tabular">{formatBytes(stats.totalBlobBytes || 0)}</span>
          <span className="foot-dot">·</span>
          <button
            className="popup-subtle-btn"
            onClick={handlePrune}
            disabled={pruning}
            data-tip="Xóa cache media thường, giữ tin thu hồi"
            data-tip-pos="top-start"
          >
            {pruning ? 'Đang dọn...' : 'Dọn cache'}
          </button>
        </div>

        <button className="popup-link-btn inline-ic" onClick={() => openVault()}>
          <span>Mở Vault</span>
          <ArrowUpRight size={14} strokeWidth={2.2} />
        </button>
      </footer>
    </div>
  );
}
