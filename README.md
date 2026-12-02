# Metakit+

Chrome Extension (Manifest V3) dành cho **Facebook, Messenger & Instagram** — khôi phục tin nhắn/media đã thu hồi (Cloud + E2EE + Instagram Direct) và tải ảnh, video HD, story, voice chuẩn định dạng gốc.

Built with **React 19 + Vite + `lucide-react` (Bun)**.

---

## Tải xuống & Cài đặt (Khuyên dùng)

Bạn không cần cài Node/Bun hay tự build — chỉ cần tải bản dựng sẵn mới nhất từ **GitHub Releases**:

👉 **[Tải bản Release mới nhất (Metakit+)](https://github.com/cecon123/metakit-plus/releases/latest)**

### Các bước cài đặt vào Chrome / Edge / Brave / Cốc Cốc

1. Truy cập [trang Releases mới nhất](https://github.com/cecon123/metakit-plus/releases/latest) và tải file **`metakit-plus-v*.zip`** ở mục **Assets**.
2. **Giải nén** file `.zip` ra một thư mục cố định trên máy (ví dụ: `~/Extensions/metakit-plus` hoặc `C:\Extensions\metakit-plus`) — không xóa thư mục này sau khi cài.
3. Mở trình duyệt và vào **`chrome://extensions/`** (Edge: `edge://extensions/`, Brave: `brave://extensions/`).
4. Bật công tắc **Developer mode (Chế độ dành cho nhà phát triển)** ở góc trên bên phải.
5. Bấm **Load unpacked (Tải tiện ích đã giải nén)** và chọn thư mục vừa giải nén (bên trong có file `manifest.json`).
6. Bấm **F5** tải lại các tab **Facebook**, **Messenger** hoặc **Instagram** đang mở để bắt đầu sử dụng.

---

## Tính năng chính

- **Khôi phục tin nhắn & media đã thu hồi (Facebook Cloud, E2EE & Instagram Direct)**
  - Bắt tin nhắn real-time trực tiếp từ Meta Lightspeed `ReStore` (Facebook/Messenger) và Instagram Relay Store (`SlideMessage`).
  - Hỗ trợ đầy đủ chữ, lịch sử chỉnh sửa, ảnh, GIF, nhãn dán, video, tin nhắn thoại, tệp đính kèm và link xem trước (XMA).
  - Hiển thị nội dung gốc **ngay trong bong bóng thu hồi** (in-place), tự động cân chỉnh độ tương phản màu theo theme chat.
  - Tự động tải thêm lịch sử tin nhắn cũ không làm giật thanh cuộn.
- **Popup & Kho lưu trữ toàn màn hình (Vault)**
  - Giao diện Vault 3 cột mô phỏng 1:1 `facebook.com/messages/t`: danh sách `Đoạn chat`, khung chat nhóm bong bóng chuẩn Messenger, panel phải dạng drill-down gom media theo tháng (`Tháng 12`, `Tháng 11`...) và Lightbox toàn màn hình nền blur ambient + dải filmstrip.
  - Popup tối giản kèm tìm nhanh, đường dẫn gốc (`/messages/t/...`, `/messages/e2ee/t/...`, `/direct/t/...`) và nút mở thẳng cuộc trò chuyện.
  - Hỗ trợ giao diện Sáng / Tối / Theo hệ thống.
- **Bộ tải Media đồng bộ UX/UI Facebook & Instagram**
  - **Story (Facebook & Instagram)**: tải ảnh gốc & video HD có tiếng từ nút ngay thanh điều khiển trên cùng (`🔇 ⏸ •••`).
  - **Tin nhắn thoại Messenger (cả Cloud & E2EE)**: thêm mục **`Tải xuống âm thanh`** chuẩn menu gốc trong `⋮`, tự giải mã E2EE và nhận diện đúng định dạng `.m4a`, `.ogg`, `.mp3`.
  - **Bài viết, Bình luận, Photo Viewer & Reels**: nút kính mờ cố định góc (tự động né nút gốc như loa `🔊` của Reels, ẩn ngay khi cuộn), nút riêng trong thanh công cụ Photo Viewer Facebook.
  - Tự động đặt tên file dễ đọc theo tác giả & thời gian (`ig_story_username_YYYYMMDD-HHmmss.mp4`, `fb_photo_Author_YYYYMMDD-HHmmss.jpg`).

---

## Tự build từ mã nguồn (Dành cho Developer)

Yêu cầu [Bun](https://bun.sh/) (`>= 1.1`):

```bash
git clone https://github.com/cecon123/metakit-plus.git
cd metakit-plus
bun install
bun run build
```

Sau khi build xong, vào `chrome://extensions/` → bật **Developer mode** → **Load unpacked** → chọn thư mục **`dist/`**.

- Chế độ watch khi phát triển: `bun run dev`
- Chạy kiểm thử tự động: `bun run test`

---

## Quy trình Release tự động (GitHub Actions)

Mỗi khi push tag dạng `v*` (ví dụ `v2.1.0`) hoặc chạy thủ công từ tab **Actions → Release Metakit+**:
- Workflow [`.github/workflows/release.yml`](.github/workflows/release.yml) tự động cài dependencies bằng Bun, chạy `bun run build` và `bun run test`, nén thư mục `dist/` thành `metakit-plus-<tag>.zip` kèm `SHA256SUMS.txt` và đăng bản phát hành lên mục **Releases**.

---

## Quyền riêng tư

Toàn bộ tin nhắn và media thu thập được lưu **100% cục bộ** trong IndexedDB trên trình duyệt của bạn. Extension không gửi bất kỳ dữ liệu nào lên máy chủ bên thứ ba.
