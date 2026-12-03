<div align="center">
  <img src="src/icons/icon128.png" width="84" height="84" alt="Metakit+ icon" />
  <h1>Metakit+</h1>
  <p>Tiện ích mở rộng trình duyệt cho <strong>Facebook</strong>, <strong>Messenger</strong> và <strong>Instagram</strong> — khôi phục tin nhắn đã thu hồi, lưu trữ hội thoại và tải media chất lượng gốc.</p>

  <p>
    <a href="https://github.com/cecon123/metakit-plus/releases/latest">
      <img src="https://img.shields.io/github/v/release/cecon123/metakit-plus?style=flat-square&color=0866FF&label=Release" alt="Latest Release" />
    </a>
    <img src="https://img.shields.io/badge/Chrome-Manifest%20V3-24292F?style=flat-square" alt="Chrome Manifest V3" />
    <img src="https://img.shields.io/badge/Privacy-100%25%20Local-16A34A?style=flat-square" alt="100% Local" />
  </p>

  <p>
    <a href="https://github.com/cecon123/metakit-plus/releases/latest"><strong>Tải bản mới nhất</strong></a>
    &nbsp;·&nbsp;
    <a href="#cài-đặt">Hướng dẫn cài đặt</a>
    &nbsp;·&nbsp;
    <a href="#phát-triển">Tự build</a>
  </p>
</div>

---

## Tính năng

| Hạng mục | Chi tiết |
| --- | --- |
| **Khôi phục tin nhắn thu hồi** | Tự động lưu nền mọi cuộc trò chuyện (kể cả khi đang mở tab/chat khác) trên Messenger (Cloud & mã hóa đầu cuối E2EE) và Instagram Direct; hiển thị nội dung gốc ngay tại vị trí tin bị thu hồi — hỗ trợ văn bản, lịch sử chỉnh sửa, ảnh, video, GIF, nhãn dán, tin nhắn thoại, tệp đính kèm và dự phòng URL gốc. |
| **Bộ Quyền riêng tư** | Bật/tắt nhanh ngay trên Popup (mặc định tắt): chặn trạng thái **Đã xem** (Cloud, E2EE & IG Direct), ẩn **Đang nhập...**, **xem Story ẩn danh** và **Làm mờ riêng tư** (`Alt + B`, di chuột để xem tạm). |
| **Kho lưu trữ (Vault)** | Quản lý lịch sử tin nhắn, tin thu hồi, media và liên kết theo từng cuộc trò chuyện; có **Chế độ tiết kiệm dung lượng** (chỉ lưu URL cho tin thường, tự tải khi bị thu hồi & dọn media E2EE cũ hơn 24h), **Sao lưu & Khôi phục** (`.zip`/`.json`), **xuất hội thoại HTML** đọc offline hoặc JSON. |
| **Tải Media & Album** | Tải ảnh gốc, video HD (Story, Reels, bài viết, bình luận), tin nhắn thoại Messenger, **tải trọn bộ Carousel/Album thành 1 file `.zip`** và **xem/tải Avatar & Ảnh bìa HD gốc** trên Facebook & Instagram. |

---

## Cài đặt

Tương thích với **Chrome**, **Edge**, **Brave**, **Cốc Cốc** và các trình duyệt nhân Chromium.

1. Tải tệp **`metakit-plus-v*.zip`** mới nhất tại trang [**GitHub Releases**](https://github.com/cecon123/metakit-plus/releases/latest) và giải nén ra một thư mục cố định trên máy.
2. Mở **`chrome://extensions/`** và bật **Developer mode** *(Chế độ dành cho nhà phát triển)* ở góc trên bên phải.
3. Chọn **Load unpacked** *(Tải tiện ích đã giải nén)* → trỏ tới thư mục vừa giải nén (chứa `manifest.json`).
4. Tải lại (`F5`) các tab Facebook, Messenger hoặc Instagram đang mở.

---

## Phát triển

Yêu cầu [Bun](https://bun.sh/) `>= 1.1`:

```bash
git clone https://github.com/cecon123/metakit-plus.git
cd metakit-plus
bun install
bun run build
```

Sau khi build, nạp thư mục **`dist/`** trong `chrome://extensions/`.

- Phát triển với chế độ tự build lại: `bun run dev`
- Chạy kiểm tra: `bun run test`

---

## Quyền riêng tư

Mọi dữ liệu tin nhắn và tệp phương tiện đều được lưu cục bộ trên trình duyệt của bạn (`IndexedDB`). **Metakit+** không thu thập thông tin cá nhân và không gửi dữ liệu ra bất kỳ máy chủ bên thứ ba nào.
