import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

import {
  ATTACHMENT_CATEGORY,
  ATTACHMENT_TYPE,
  DEFAULT_SETTINGS,
  buildMessengerThreadUrl,
  deduplicateAttachments,
  extFromMime,
  extFromUrl,
  formatBreadcrumb,
  formatBytes,
  formatDuration,
  formatMessengerPath,
  formatRelativeTime,
  getAttachmentCategory,
  getAttachmentFallbackUrl,
  getMeaningfulEditHistory,
  isRenderableAttachment,
  isSystemNoticeText,
  isValidHttpUrl,
  isVaultedText,
  parseDashManifestUrls,
  sanitizeDownloadFilename,
} from '../src/shared/constants.js';
import {
  deduplicateMessages,
  hasRecoveredContent,
  mergeAttachmentRecord,
  mergeMessageRecord,
} from '../src/shared/db.js';
import { buildCandidateUrls } from '../src/background/media-queue.js';
import { buildZipBytes, parseZipEntries } from '../src/shared/zip.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

// 1. Manifest & file integrity check (validates built dist/ if present + root source)
const manifest = JSON.parse(fs.readFileSync(path.join(root, 'manifest.json'), 'utf8'));
assert.equal(manifest.manifest_version, 3);
assert.ok(fs.existsSync(path.join(root, manifest.background.service_worker)));
assert.ok(fs.existsSync(path.join(root, manifest.action.default_popup)));
for (const iconPath of Object.values(manifest.icons)) {
  assert.ok(fs.existsSync(path.join(root, iconPath)), `Missing icon: ${iconPath}`);
}
for (const cs of manifest.content_scripts) {
  for (const jsPath of cs.js) {
    assert.ok(fs.existsSync(path.join(root, jsPath)), `Missing content script: ${jsPath}`);
  }
}

const distManifestPath = path.join(root, 'dist', 'manifest.json');
if (fs.existsSync(distManifestPath)) {
  const distManifest = JSON.parse(fs.readFileSync(distManifestPath, 'utf8'));
  assert.equal(distManifest.name, 'Metakit+');
  assert.ok(fs.existsSync(path.join(root, 'dist', distManifest.background.service_worker)), 'Missing built service worker in dist/');
  assert.ok(fs.existsSync(path.join(root, 'dist', distManifest.action.default_popup)), 'Missing built popup in dist/');
  assert.ok(fs.existsSync(path.join(root, 'dist', 'src/ui/vault.html')), 'Missing built vault in dist/');
}

// 2. Syntax check core JS files
const jsFiles = [
  'src/shared/constants.js',
  'src/shared/db.js',
  'src/background/media-queue.js',
  'src/background/service-worker.js',
  'src/content/inject.js',
  'src/content/content.js',
];
for (const f of jsFiles) {
  execFileSync('node', ['--check', path.join(root, f)]);
}

// 3. Attachment classification across all Messenger types
assert.equal(getAttachmentCategory(ATTACHMENT_TYPE.STICKER), ATTACHMENT_CATEGORY.STICKER);
assert.equal(getAttachmentCategory(ATTACHMENT_TYPE.THIRD_PARTY_STICKER), ATTACHMENT_CATEGORY.STICKER);
assert.equal(getAttachmentCategory(ATTACHMENT_TYPE.IMAGE), ATTACHMENT_CATEGORY.IMAGE);
assert.equal(getAttachmentCategory(ATTACHMENT_TYPE.ANIMATED_IMAGE), ATTACHMENT_CATEGORY.GIF);
assert.equal(getAttachmentCategory(ATTACHMENT_TYPE.IMAGE, 'image/gif'), ATTACHMENT_CATEGORY.GIF);
assert.equal(getAttachmentCategory(ATTACHMENT_TYPE.VIDEO), ATTACHMENT_CATEGORY.VIDEO);
assert.equal(getAttachmentCategory(ATTACHMENT_TYPE.EPHEMERAL_VIDEO), ATTACHMENT_CATEGORY.VIDEO);
assert.equal(getAttachmentCategory(ATTACHMENT_TYPE.AUDIO), ATTACHMENT_CATEGORY.AUDIO);
assert.equal(getAttachmentCategory(ATTACHMENT_TYPE.SOUND_BITE), ATTACHMENT_CATEGORY.AUDIO);
assert.equal(getAttachmentCategory(ATTACHMENT_TYPE.FILE), ATTACHMENT_CATEGORY.FILE);
assert.equal(getAttachmentCategory(ATTACHMENT_TYPE.XMA), ATTACHMENT_CATEGORY.XMA);

// 4. DASH manifest XML parsing (picks highest bandwidth video + unescapes &amp;)
const sampleDash = `
<MPD>
  <AdaptationSet>
    <Representation mimeType="video/mp4" bandwidth="400000">
      <BaseURL>https://video.fbcdn.net/low.mp4?a=1&amp;b=2</BaseURL>
    </Representation>
    <Representation mimeType="video/mp4" bandwidth="2500000">
      <BaseURL>https://video.fbcdn.net/hd.mp4?a=1&amp;b=2</BaseURL>
    </Representation>
    <Representation mimeType="audio/mp4" bandwidth="128000">
      <BaseURL>https://video.fbcdn.net/audio.m4a?x=1&amp;y=2</BaseURL>
    </Representation>
  </AdaptationSet>
</MPD>`;
const dash = parseDashManifestUrls(sampleDash);
assert.equal(dash.videoUrl, 'https://video.fbcdn.net/hd.mp4?a=1&b=2');
assert.equal(dash.audioUrl, 'https://video.fbcdn.net/audio.m4a?x=1&y=2');

// 5. buildCandidateUrls fallback chain
const videoUrls = buildCandidateUrls({
  category: 'video',
  playableUrl: 'https://scontent.fbcdn.net/v.mp4',
  playableUrlFallback: 'https://scontent.fbcdn.net/v2.mp4',
  dashManifest: sampleDash,
});
assert.deepEqual(videoUrls, [
  'https://scontent.fbcdn.net/v.mp4',
  'https://scontent.fbcdn.net/v2.mp4',
  'https://video.fbcdn.net/hd.mp4?a=1&b=2',
]);

// 6. Unsent preservation & edit history merge logic
const { merged: saved1, newlyUnsent: u1 } = mergeMessageRecord(null, {
  messageId: 'mid.1',
  threadKey: '12345',
  senderId: '999',
  timestampMs: 1796224352000,
  text: 'Bí mật ban đầu',
  isUnsent: false,
});
assert.equal(u1, false);
assert.equal(saved1.text, 'Bí mật ban đầu');
assert.equal(saved1.isUnsent, 0);

// Message gets edited
const { merged: edited } = mergeMessageRecord(saved1, {
  messageId: 'mid.1',
  text: 'Bí mật đã sửa',
  editCount: 1,
  isUnsent: false,
});
assert.equal(edited.text, 'Bí mật đã sửa');
assert.equal(edited.editHistory.length, 1);
assert.equal(edited.editHistory[0].text, 'Bí mật ban đầu');

// Message gets unsent (Facebook clears text to null!)
const { merged: unsent, newlyUnsent: u2 } = mergeMessageRecord(edited, {
  messageId: 'mid.1',
  text: null,
  isUnsent: true,
  unsentTimestampMs: 1796224399000,
});
assert.equal(u2, true);
assert.equal(unsent.isUnsent, 1);
assert.equal(unsent.text, 'Bí mật đã sửa', 'Must preserve original text when unsent!');
assert.equal(unsent.unsentTimestampMs, 1796224399000);

// Subsequent re-sync must NOT clear isUnsent or text
const { merged: resynced, newlyUnsent: u3 } = mergeMessageRecord(unsent, {
  messageId: 'mid.1',
  text: '',
  isUnsent: false,
});
assert.equal(u3, false);
assert.equal(resynced.isUnsent, 1);
assert.equal(resynced.text, 'Bí mật đã sửa');

// 7. Attachment merge preserves saved blobKey
const att1 = mergeAttachmentRecord(null, {
  messageId: 'mid.1',
  attachmentFbid: 'att_1',
  category: 'video',
  filename: 'clip.mp4',
  blobKey: 'att:att_1',
});
const att2 = mergeAttachmentRecord(att1, {
  messageId: 'mid.1',
  attachmentFbid: 'att_1',
  filename: '',
  blobKey: '',
});
assert.equal(att2.blobKey, 'att:att_1');
assert.equal(att2.filename, 'clip.mp4');
assert.equal(att2.blobStatus, 'saved');

// 8. Pure BigInt I64 decoding check (matches live Messenger ReStore [418, 926624815] & negative low word!)
function i64ToString(v) {
  const hi = BigInt(v[0]);
  const lo = BigInt(v[1] >>> 0);
  return ((hi << 32n) | lo).toString();
}
assert.equal(i64ToString([418, 926624815]), String(418n * 4294967296n + 926624815n));
assert.equal(i64ToString([0, -1]), '4294967295');
assert.equal(i64ToString([-1, -1]), '-1');
assert.equal(formatBytes(1536), '1.5 KB');
assert.equal(formatDuration(125000), '2:05');

// 9. Vaulted text detection & clean plaintext upgrade without polluting editHistory
const garbled = '1000000001##1000000002AQKHSLqaGXBh+3j3H83I2F2CBQx39QN21PKTjt+wMI1gJwpO3/cCSX7EwgC41000000001##1000000002';
assert.equal(isVaultedText(garbled), true);
assert.equal(isVaultedText('Xin chào Alice'), false);
const { merged: vaultedOld } = mergeMessageRecord(null, { messageId: 'mid.v1', text: garbled, isUnsent: false });
const { merged: upgradedPlain } = mergeMessageRecord(vaultedOld, { messageId: 'mid.v1', text: 'Xin chào Alice', isUnsent: false });
assert.equal(upgradedPlain.text, 'Xin chào Alice');
assert.equal(upgradedPlain.editHistory.length, 0, 'Upgrading vaulted text must not pollute editHistory');

// 10. Messenger thread URLs, paths, relative times, and 1:1 vs group breadcrumbs
assert.equal(
  buildMessengerThreadUrl('1000000000000001', 'FBBroker'),
  'https://www.facebook.com/messages/t/1000000000000001'
);
assert.equal(
  buildMessengerThreadUrl('2000000000000002', 'WhatsApp'),
  'https://www.facebook.com/messages/e2ee/t/2000000000000002'
);
assert.equal(buildMessengerThreadUrl('', 'FBBroker'), 'https://www.facebook.com/messages/');
assert.equal(formatMessengerPath('2000000000000002', 'WhatsApp'), '/messages/e2ee/t/2000000000000002');
assert.equal(formatMessengerPath('1000000000000001', 'FBBroker'), '/messages/t/1000000000000001');
assert.equal(formatBreadcrumb('Study Group', 'Bob', false), 'Study Group › Bob');
assert.equal(formatBreadcrumb('Alice', 'Alice', false), 'Alice');
assert.equal(formatBreadcrumb('Alice', 'Me', true), 'Alice › Bạn');
const baseNow = 1796228600000;
assert.equal(formatRelativeTime(baseNow - 20_000, baseNow), 'Vừa xong');
assert.equal(formatRelativeTime(baseNow - 5 * 60_000, baseNow), '5 phút');
assert.equal(formatRelativeTime(baseNow - 3 * 3600_000, baseNow), '3 giờ');

// 11. Download permission, real MIME/URL extension detection & filename sanitization
assert.ok(manifest.permissions.includes('downloads'), 'downloads permission required for media downloader');
assert.equal(extFromMime('audio/mp4; codecs="mp4a.40.2"'), 'm4a');
assert.equal(extFromMime('audio/ogg'), 'ogg');
assert.equal(extFromMime('video/mp4'), 'mp4');
assert.equal(extFromMime('image/webp'), 'webp');
assert.equal(extFromUrl('https://scontent-hkg1-1.xx.fbcdn.net/v/t39/photo.jpg?oe=123'), 'jpg');
assert.equal(extFromUrl('https://scontent-hkg1-1.xx.fbcdn.net/o1/v/t2/clip.mp4?efg=abc'), 'mp4');
assert.equal(sanitizeDownloadFilename('fb_story_Sample Author:123', 'mp4'), 'fb_story_Sample_Author_123.mp4');
assert.ok(sanitizeDownloadFilename('fb_story_test/a:b*c', 'mp4').endsWith('.mp4'));
assert.ok(!/[<>:"/\\|?*]/.test(sanitizeDownloadFilename('bad:name/with*chars?', 'jpg')));

// 12. Metakit+ rebrand & Instagram Direct URL / manifest / platform support
assert.equal(manifest.name, 'Metakit+');
assert.ok(manifest.host_permissions.includes('https://www.instagram.com/*'), 'Instagram host permission required');
assert.ok(
  manifest.content_scripts.every((cs) => cs.matches.includes('https://www.instagram.com/*')),
  'All content scripts must match instagram.com'
);
assert.equal(
  buildMessengerThreadUrl('3000000000000003', 'FBBroker', 'instagram'),
  'https://www.instagram.com/direct/t/3000000000000003/'
);
assert.equal(buildMessengerThreadUrl('', '', 'instagram'), 'https://www.instagram.com/direct/inbox/');
assert.equal(
  formatMessengerPath('3000000000000003', 'FBBroker', 'instagram'),
  '/direct/t/3000000000000003'
);
const { merged: igMsg } = mergeMessageRecord(null, {
  messageId: 'ig.1',
  threadKey: '3000000000000003',
  platform: 'instagram',
  text: 'Hello IG',
});
assert.equal(igMsg.platform, 'instagram');

// 13. Avatar URL hygiene (rejects FB relative fallback paths) & system E2EE notice detection
assert.equal(isValidHttpUrl('https://scontent-hkg4-1.xx.fbcdn.net/v/t39/avatar.jpg'), true);
assert.equal(isValidHttpUrl('/messaging/lightspeed/media_fallback/?entity_id=123'), false);
assert.equal(isValidHttpUrl(''), false);
assert.equal(isSystemNoticeText('Tin nhắn và cuộc gọi được bảo mật bằng tính năng mã hóa đầu cuối.'), true);
assert.equal(isSystemNoticeText('Messages and calls are secured with end-to-end encryption.'), true);
assert.equal(isSystemNoticeText('Hello anh em'), false);

// 14. Instagram optimistic send duplicate & false-unsend echo deduplication
const t0 = 1796267520000;
const deduped = deduplicateMessages([
  { messageId: 'client:1', offlineThreadingId: 'otid_9', threadKey: 'ig_t1', platform: 'instagram', isOutgoing: true, isUnsent: 1, text: 'hi', timestampMs: t0, unsentTimestampMs: t0 + 1000 },
  { messageId: 'client:2', offlineThreadingId: '', threadKey: 'ig_t1', platform: 'instagram', isOutgoing: true, isUnsent: 1, text: 'hi', timestampMs: t0 + 200, unsentTimestampMs: t0 + 1500 },
  { messageId: 'srv_9', offlineThreadingId: 'otid_9', threadKey: 'ig_t1', platform: 'instagram', isOutgoing: true, isUnsent: 0, text: 'hi', timestampMs: t0 + 500 },
  { messageId: 'srv_real_unsent', offlineThreadingId: 'otid_8', threadKey: 'ig_t1', platform: 'instagram', isOutgoing: false, isUnsent: 1, text: 'tin thu hồi thật', timestampMs: t0 - 60000, unsentTimestampMs: t0 },
]);
assert.equal(deduped.length, 2, 'Must collapse IG optimistic duplicates while keeping confirmed + real unsent');
assert.ok(deduped.some((m) => m.messageId === 'srv_9' && !m.isUnsent));
assert.ok(deduped.some((m) => m.messageId === 'srv_real_unsent' && m.isUnsent === 1));

// 15. Pure-JS ZIP writer + reader round-trip (UTF-8 filenames + binary payloads)
const sampleText = new TextEncoder().encode('{"app":"Metakit+","msg":"Xin chào Việt Nam"}');
const sampleBin = new Uint8Array([0, 1, 2, 255, 128, 64, 42, 99]);
const zipBytes = buildZipBytes([
  { name: 'vault.json', data: sampleText },
  { name: 'blobs/ảnh_01.bin', data: sampleBin },
]);
assert.equal(zipBytes[0], 0x50);
assert.equal(zipBytes[1], 0x4b);
const parsedZip = await parseZipEntries(zipBytes);
assert.equal(parsedZip.length, 2);
assert.equal(parsedZip[0].name, 'vault.json');
assert.equal(new TextDecoder().decode(parsedZip[0].data), '{"app":"Metakit+","msg":"Xin chào Việt Nam"}');
assert.equal(parsedZip[1].name, 'blobs/ảnh_01.bin');
assert.deepEqual(Array.from(parsedZip[1].data), Array.from(sampleBin));

// 16. Verify live-captured 2026 Privacy Suite patterns exist in inject.js
const injectSrc = fs.readFileSync(new URL('../src/content/inject.js', import.meta.url), 'utf8');
assert.ok(injectSrc.includes('useIGDMarkThreadAsReadMutation'), 'Must block IG Direct GraphQL read receipt');
assert.ok(injectSrc.includes('PolarisStoriesV3SeenMutation'), 'Must block IG Story seen mutation');
assert.ok(injectSrc.includes('storiesUpdateStorySeenReceiptsLastSeenTime'), 'Must block FB Story seen receipt mutation');
assert.ok(injectSrc.includes('sendChatStateFromComposer'), 'Must block Messenger E2EE typing RPC');
assert.ok(injectSrc.includes('wmiMessengerMarkThreadRead'), 'Must block Messenger E2EE read receipt RPC');
assert.ok(injectSrc.includes('MessagePort.prototype.postMessage'), 'Must intercept E2EE Worker MessagePort bridge');
assert.ok(injectSrc.includes('tryHookMawBridge'), 'Must hook MAWBridge.getBridge() cleanly');

// 17. Whitespace-only server trim must NOT create false editHistory, & tombstone XMA must NOT count as recovered content
const { merged: mTrim1 } = mergeMessageRecord(null, { messageId: 'trim_1', threadKey: 't1', text: 'alo ae ' });
const { merged: mTrim2 } = mergeMessageRecord(mTrim1, { messageId: 'trim_1', threadKey: 't1', text: 'alo ae' });
assert.equal(mTrim2.editHistory.length, 0, 'Trailing-space trim must not create fake editHistory');
assert.equal(getMeaningfulEditHistory({ text: 'alo ae', editHistory: [{ text: 'alo ae ' }] }).length, 0);
assert.equal(getMeaningfulEditHistory({ text: 'alo anh em', editHistory: [{ text: 'alo ae' }] }).length, 1);
const tombstoneAtt = { category: 'xma', attachmentType: 7, titleText: '', subtitleText: '', actionUrl: '', descriptionText: 'Bạn đã xóa một tin nhắn' };
assert.equal(isRenderableAttachment(tombstoneAtt), false, 'Tombstone XMA must not be renderable');
assert.equal(hasRecoveredContent({ isUnsent: 1, text: null, hasAttachments: true }, [tombstoneAtt]), false, 'Pre-install tombstone XMA must not count as recovered');
assert.equal(hasRecoveredContent({ isUnsent: 1, text: null, hasAttachments: true }, [{ category: 'xma', attachmentType: 7, titleText: 'Reel hay', actionUrl: 'https://instagram.com/reel/1' }]), true);

// 18. Deduplicate Messenger ReStore XMA parent + attachment_items child (`<fbid>_item_0`)
const dupXmas = deduplicateAttachments([
  { attachmentFbid: '9001', category: 'xma', titleText: 'cecon123 - Overview', subtitleText: 'github.com', actionUrl: 'https://github.com/cecon123', previewBlobKey: 'b1' },
  { attachmentFbid: '9001_item_0', category: 'xma', titleText: 'cecon123 - Overview', subtitleText: '', actionUrl: '', previewBlobKey: 'b2' },
]);
assert.equal(dupXmas.length, 1, 'Must collapse duplicate XMA child item into single parent card');
assert.equal(dupXmas[0].subtitleText, 'github.com');

// 19. Attachment remote fallback URL resolution & background E2EE decrypt hook
assert.equal(
  getAttachmentFallbackUrl({ category: 'image', playableUrl: '', previewUrl: 'https://scontent.xx.fbcdn.net/v/img.jpg' }),
  'https://scontent.xx.fbcdn.net/v/img.jpg'
);
assert.equal(
  getAttachmentFallbackUrl({ category: 'file', playableUrl: 'https://cdn.fbsbx.com/doc.pdf', previewUrl: '' }),
  'https://cdn.fbsbx.com/doc.pdf'
);
assert.equal(getAttachmentFallbackUrl({ category: 'image', playableUrl: '/relative/path' }), '');
assert.ok(injectSrc.includes('getBlobDataUrlByPlaintextHash'), 'Must auto-decrypt E2EE media in background');

// 20. Storage Saver Mode default & service-worker force-fetch on unsend + 24h GC wiring
assert.equal(DEFAULT_SETTINGS.storageSaverMode, false);
const swSrc = fs.readFileSync(new URL('../src/background/service-worker.js', import.meta.url), 'utf8');
assert.ok(swSrc.includes('pruneOldNonUnsentBlobs'), 'SW must prune old non-unsent blobs in storageSaverMode');
assert.ok(swSrc.includes('force: true'), 'SW must force-fetch media of newly unsent messages in storageSaverMode');

// 21. Comprehensive anti-duplicate suite: E2EE suffix, superseded originalMessageId, unlinked tombstone, & duplicate media attachments
const baseT = 1796300000000;
const dupAttMap = new Map([
  ['7511410559175220058', [{ attachmentFbid: 'a1', category: 'image', blobKey: 'att:a1', playableUrl: 'https://scontent.xx.fbcdn.net/v/1234567890_img_n.jpg?oh=1' }]],
  ['61595101945268@msgr.7511410559175220058', [{ attachmentFbid: 'a1_item_0', category: 'image', blobKey: '', playableUrl: 'https://scontent.xx.fbcdn.net/v/1234567890_img_n.jpg?oh=2' }]],
]);
const dedupAll = deduplicateMessages(
  [
    // E2EE optimistic numeric ID + server confirmed @msgr.<same digits> (empty otid!)
    { messageId: '7511410559175220058', threadKey: 'e2ee_1', senderId: 'u1', transportKey: 'WhatsApp', isOutgoing: true, isUnsent: 0, text: 'hello e2ee', timestampMs: baseT },
    { messageId: '61595101945268@msgr.7511410559175220058', threadKey: 'e2ee_1', senderId: 'u1', transportKey: 'WhatsApp', isOutgoing: true, isUnsent: 0, text: 'hello e2ee', timestampMs: baseT + 300 },
    // Superseded originalMessageId re-inserted by stale scan
    { messageId: 'old_orig_1', threadKey: 'e2ee_1', senderId: 'u2', isUnsent: 0, text: 'bi thu hoi', timestampMs: baseT + 10000 },
    { messageId: 'new_unsent_1', originalMessageId: 'old_orig_1', threadKey: 'e2ee_1', senderId: 'u2', isUnsent: 1, text: 'bi thu hoi', timestampMs: baseT + 10000 },
    // Unlinked E2EE tombstone right beside its alive original (within 2.5s)
    { messageId: 'alive_fast_1', threadKey: 'e2ee_1', senderId: 'u2', isUnsent: 0, text: 'xoa nhanh', timestampMs: baseT + 20000 },
    { messageId: 'tomb_fast_1', threadKey: 'e2ee_1', senderId: 'u2', isUnsent: 1, text: null, timestampMs: baseT + 20100 },
    // Legitimate two separate "ok" messages 10s apart must NOT be collapsed!
    { messageId: 'mid.$ok1', threadKey: 'e2ee_1', senderId: 'u1', isOutgoing: true, isUnsent: 0, text: 'ok', timestampMs: baseT + 40000 },
    { messageId: 'mid.$ok2', threadKey: 'e2ee_1', senderId: 'u1', isOutgoing: true, isUnsent: 0, text: 'ok', timestampMs: baseT + 50000 },
  ],
  dupAttMap
);
assert.equal(dedupAll.length, 5, 'Must collapse E2EE suffix, superseded orig, and unlinked tombstone while keeping 2 distinct ok msgs');
assert.equal(dupAttMap.get('61595101945268@msgr.7511410559175220058')?.length, 1, 'Merged winner must collapse duplicate image attachment into 1');
assert.equal(dupAttMap.get('61595101945268@msgr.7511410559175220058')[0].blobKey, 'att:a1', 'Merged attachment must keep richer blobKey');
const mergedFast = dedupAll.find((m) => m.messageId === 'tomb_fast_1');
assert.equal(mergedFast?.text, 'xoa nhanh', 'Unlinked fast tombstone must inherit original text');

// Duplicate non-XMA image attachments by same CDN token or blobKey
const dedupImgs = deduplicateAttachments([
  { attachmentFbid: 'p1', category: 'image', blobKey: 'att:p1', playableUrl: 'https://scontent.xx.fbcdn.net/v/999888777_photo_n.jpg?oh=aaa' },
  { attachmentFbid: 'p2', category: 'image', blobKey: '', playableUrl: 'https://scontent.xx.fbcdn.net/v/999888777_photo_n.jpg?oh=bbb' },
]);
assert.equal(dedupImgs.length, 1, 'Duplicate images sharing same CDN filename token must collapse into 1');
assert.equal(dedupImgs[0].blobKey, 'att:p1');

// XMA link shim unwrapping (l.facebook.com/l.php?u=...) + field merging (keeps blobKey from one & subtitleText from other)
const dedupShimXma = deduplicateAttachments([
  { attachmentFbid: 'x1', category: 'xma', titleText: '', subtitleText: 'github.com', actionUrl: 'https://l.facebook.com/l.php?u=https%3A%2F%2Fgithub.com%2Fcecon123%2Fmetakit-plus%2F&h=AT0xyz' },
  { attachmentFbid: 'x2', category: 'xma', titleText: 'metakit-plus', subtitleText: '', actionUrl: 'https://github.com/cecon123/metakit-plus', previewBlobKey: 'pb_x2' },
]);
assert.equal(dedupShimXma.length, 1, 'XMA shim URL and raw URL must collapse into 1 card');
assert.equal(dedupShimXma[0].subtitleText, 'github.com', 'Merged XMA must preserve subtitleText');
assert.equal(dedupShimXma[0].previewBlobKey, 'pb_x2', 'Merged XMA must preserve previewBlobKey');

// Media-only duplicate messages (empty text, same photo CDN token at same timestamp)
const mediaDupMap = new Map([
  ['client:img_1', [{ attachmentFbid: 'm1', category: 'image', blobKey: 'att:m1', playableUrl: 'https://scontent.xx.fbcdn.net/v/555444333222_pic_n.jpg?oh=1' }]],
  ['mid.$img_1', [{ attachmentFbid: 'm2', category: 'image', blobKey: '', playableUrl: 'https://scontent.xx.fbcdn.net/v/555444333222_pic_n.jpg?oh=2' }]],
]);
const dedupMediaMsgs = deduplicateMessages(
  [
    { messageId: 'client:img_1', threadKey: 'th_m', senderId: 'u1', isOutgoing: true, isUnsent: 0, text: '', hasAttachments: true, timestampMs: baseT },
    { messageId: 'mid.$img_1', threadKey: 'th_m', senderId: 'u1', isOutgoing: true, isUnsent: 0, text: '', hasAttachments: true, timestampMs: baseT + 400 },
  ],
  mediaDupMap
);
assert.equal(dedupMediaMsgs.length, 1, 'Media-only optimistic + confirmed twin must collapse into 1');
assert.equal(dedupMediaMsgs[0].messageId, 'mid.$img_1');
assert.equal(mediaDupMap.get('mid.$img_1')?.[0]?.blobKey, 'att:m1', 'Confirmed media message must absorb blobKey from dropped twin');

// 22. Storage Saver Mode: sticker URL preservation, cache invalidation on prune, & migrated attachment relinking
const mqSrc = fs.readFileSync(new URL('../src/background/media-queue.js', import.meta.url), 'utf8');
const dbSrc = fs.readFileSync(new URL('../src/shared/db.js', import.meta.url), 'utf8');
assert.ok(mqSrc.includes('pruned?.prunedCount > 0) clearMemoryCaches()'), 'media-queue must clear knownSaved after quota prune');
assert.ok(mqSrc.includes('linkStickerBlobToMessage(messageId, stickerId, \'\''), 'Storage Saver must still persist sticker URLs');
assert.ok(dbSrc.includes('m?.originalMessageId === oldMsgId'), 'linkAttachmentBlob must follow migrated messageId after E2EE decrypt');

// 23. Instagram stub_* placeholder collapse + inject.js E2EE category/size settings & independent media downloader
const dedupStub = deduplicateAttachments([
  { attachmentFbid: 'stub_m99', category: 'xma', titleText: 'Hình ảnh đính kèm' },
  { attachmentFbid: 'real_img_99', category: 'image', playableUrl: 'https://scontent.cdninstagram.com/v/photo_99.jpg' },
]);
assert.equal(dedupStub.length, 1, 'Must drop IG stub_* placeholder whenever real hydrated attachment exists');
assert.equal(dedupStub[0].attachmentFbid, 'real_img_99');
assert.ok(injectSrc.includes('isE2eeCategoryEnabled'), 'Background E2EE auto-fetch must honor media category toggles');
assert.ok(injectSrc.includes('!settings.enabled && !settings.showMediaDownloadButtons'), 'Media downloader must keep working even when auto-save is paused');

// 24. Pass 4 invariants: optimistic row can never overwrite confirmed row, cross-batch attachment redirect, & originalMessageId blob protection
const htmlSrc = fs.readFileSync(new URL('../src/shared/html-export.js', import.meta.url), 'utf8');
assert.ok(dbSrc.includes('!isOptimisticMessageId(incoming)'), 'Optimistic incoming row must never supersede a confirmed server row');
assert.ok(dbSrc.includes('const targetExisting = await reqToPromise(attStore.get(targetAttId))'), 'Attachment migration must merge instead of overwriting existing blobKey');
assert.ok(dbSrc.includes('r.originalMessageId === targetMsgId'), 'Cross-batch late attachments must redirect to superseding messageId');
assert.ok(htmlSrc.includes('deduplicateAttachments(attachments)'), 'HTML export must deduplicate attachments');

// 25. Exact screenshot bug: duplicate E2EE/Cloud image & video on the SAME message (different blobKey, empty filename, no URL or re-encoded size)
// (a) E2EE image with empty filename & empty URL, different blobKey/fbid, same filesize
const dupE2eePhoto = deduplicateAttachments([
  { attachmentFbid: '7511410559175220058', category: 'image', transportKey: 'WhatsApp', blobKey: 'att:7511410559175220058', filename: '', filesize: 198369, previewWidth: 1920, previewHeight: 1080 },
  { attachmentFbid: 'VtcRKUbQz5_YGP-rSw7dxGXaVXFbHQ6MKVCtq5BWkWA', category: 'image', transportKey: 'WhatsApp', blobKey: 'att:VtcRKUbQz5', filename: '', filesize: 198369, previewWidth: 1920, previewHeight: 1080 },
]);
assert.equal(dupE2eePhoto.length, 1, 'E2EE optimistic + confirmed image with empty filename must collapse to 1');

// (b) Cloud re-encoded photo/video where optimistic has no remote URL & different filesize from confirmed CDN copy
const dupCloudReencoded = deduplicateAttachments([
  { attachmentFbid: 'opt_1', category: 'video', transportKey: 'FBBroker', blobKey: 'att:opt_1', playableUrl: '', filesize: 1200000, previewWidth: 480, previewHeight: 853, fromOptimistic: true },
  { attachmentFbid: '29398035876519992', category: 'video', transportKey: 'FBBroker', blobKey: 'att:29398035876519992', playableUrl: 'https://video.xx.fbcdn.net/v/clip.mp4', filesize: 1019644, previewWidth: 480, previewHeight: 853 },
]);
assert.equal(dupCloudReencoded.length, 1, 'Cloud optimistic local-only video + confirmed CDN video must collapse to 1');
assert.equal(dupCloudReencoded[0].attachmentFbid, '29398035876519992');

// (c) Identical binary blob signature catches duplicates even when filesize/filename/URL are all missing
const sigMap = new Map([
  ['att:k1', '88421:deadbeef:cafebabe'],
  ['att:k2', '88421:deadbeef:cafebabe'],
]);
const dupByBlobSig = deduplicateAttachments([
  { attachmentFbid: 'f1', category: 'image', blobKey: 'att:k1', filename: '', filesize: 0 },
  { attachmentFbid: 'f2', category: 'image', blobKey: 'att:k2', filename: '', filesize: 0 },
], sigMap);
assert.equal(dupByBlobSig.length, 1, 'Identical blob content signature must collapse to 1');

// (d) Two genuinely DIFFERENT photos in a 2-photo album message must NOT be collapsed!
const twoRealPhotos = deduplicateAttachments([
  { attachmentFbid: '1001', category: 'image', transportKey: 'FBBroker', blobKey: 'att:1001', playableUrl: 'https://scontent.xx.fbcdn.net/v/aaa111111111_n.jpg', filesize: 67438, previewWidth: 480, previewHeight: 853 },
  { attachmentFbid: '1002', category: 'image', transportKey: 'FBBroker', blobKey: 'att:1002', playableUrl: 'https://scontent.xx.fbcdn.net/v/bbb222222222_n.jpg', filesize: 93885, previewWidth: 480, previewHeight: 853 },
], new Map([['att:1001', '67438:1111:2222'], ['att:1002', '93885:3333:4444']]));
assert.equal(twoRealPhotos.length, 2, 'Two distinct photos in an album must both be preserved');

console.log('ALL SELF-CHECKS PASSED ✓');
