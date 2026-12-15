# Test liên kết TikTok

Trang `/tiktok` dùng để kiểm tra các API TikTok rewards của backend với TikTok thật: liên kết tài khoản, đăng ký video, gửi yêu cầu thưởng và hủy liên kết. Mỗi request hiển thị HTTP status và JSON backend trả về.

## Vì sao dùng nền tảng Desktop của TikTok

- Login Kit for Web bắt buộc redirect URI `https` trên domain thật và không dùng PKCE, trong khi backend bắt buộc `code_verifier` (luồng mobile).
- Login Kit for Desktop cho phép redirect về `localhost` có cổng và bắt buộc PKCE. Backend nhận đúng `{ auth_code, code_verifier }` giống app mobile, nên không cần sửa backend.
- TikTok Desktop tính `code_challenge` bằng **SHA-256 dạng hex** (không phải base64url như RFC 7636). `src/lib/server/tiktok.ts` làm đúng cách này.

## Cấu hình app TikTok (Sandbox)

1. Trong app TikTok, chuyển sang **Sandbox**, thêm tài khoản TikTok dùng để test vào **Target users**.
2. Ở **Platforms**, bật **Desktop**.
3. Trong **Login Kit**, thêm redirect URI cho Desktop: `https://localhost:3000/tiktok/callback` (nếu chạy `npm run dev:https`) hoặc `http://localhost:3000/tiktok/callback` (nếu chạy `npm run dev`). Không có dấu `/` cuối, không query, không `#`.
4. **Scopes**: `user.info.basic` và `video.list`.
5. Lấy **Client key** và **Client secret** của Sandbox.

Desktop chỉ dùng để test. Trước khi submit review, bỏ Desktop nếu app không dùng nền tảng này.

## Biến môi trường

FE `.env.local`:

```env
TIKTOK_CLIENT_KEY=<client key sandbox>
TIKTOK_REDIRECT_URI=https://localhost:3000/tiktok/callback
```

Backend `.env` (bộ key cùng app/sandbox):

```env
TIKTOK_CLIENT_KEY=<client key sandbox>
TIKTOK_CLIENT_SECRET=<client secret sandbox>
TIKTOK_REDIRECT_URI=https://localhost:3000/tiktok/callback
TIKTOK_TOKEN_KEY=<openssl rand -base64 32>
```

`TIKTOK_REDIRECT_URI` phải giống nhau từng ký tự ở FE, backend và Login Kit. Client secret chỉ nằm ở backend. Đổi biến thì khởi động lại cả Next.js và backend. Backend cần đã chạy `npx prisma migrate deploy`.

## Luồng

1. Đăng nhập Mangix bằng Google hoặc Facebook ở trang chủ, rồi bấm **Test TikTok rewards** (hoặc mở `/tiktok`).
2. **Liên kết TikTok** gọi `GET /api/tiktok/authorize`. Route kiểm tra cấu hình và phiên đăng nhập, tạo `state` và `code_verifier`, lưu vào cookie HttpOnly `mangix_tiktok_oauth` 10 phút, rồi chuyển sang `https://www.tiktok.com/v2/auth/authorize/` với `code_challenge` hex và `code_challenge_method=S256`.
3. TikTok quay về `/tiktok/callback?code&state`. Route so `state`, xóa cookie, gửi `POST ${AUTH_API_URL}/rewards/tiktok/account { auth_code, code_verifier }` kèm access token Mangix, rồi chuyển về `/tiktok` với kết quả.
4. Các nút còn lại đi qua `/api/tiktok/[...path]`. Proxy chỉ cho phép `GET account`, `DELETE account`, `GET videos` (`page`, `pageSize`), `POST videos` và `POST videos/<uuid>/requests`, kèm Bearer từ cookie. Request thay đổi dữ liệu phải cùng origin.

## Đọc kết quả

| Mã | Nguyên nhân thường gặp |
|---|---|
| `frontend_not_configured` | FE thiếu `TIKTOK_CLIENT_KEY` hoặc `TIKTOK_REDIRECT_URI` |
| `redirect_uri_mismatch` | `TIKTOK_REDIRECT_URI` của FE không phải `<origin đang mở>/tiktok/callback` |
| `state_mismatch` | Bấm lại từ trang khác, quá 10 phút, hoặc mở callback trực tiếp |
| `non_sandbox_target` (hiện trên trang TikTok, không quay về FE) | Tài khoản TikTok đang đăng nhập chưa có trong Target users của Sandbox |
| `access_denied` | Người dùng hủy trên TikTok |
| HTTP 500 `TikTok is not configured` | Backend thiếu hoặc sai `TIKTOK_*` (kể cả `TIKTOK_TOKEN_KEY` không phải 32 byte base64) |
| `tiktok_auth_failed` | Redirect URI backend không khớp, sai bộ client key/secret, hoặc code đã dùng |
| `tiktok_scope_missing` | Chưa bật hoặc chưa đồng ý đủ 2 scope |
| `tiktok_video_not_owned` | Video không thuộc tài khoản TikTok đã liên kết (hoặc đã xóa) |
| `tiktok_relink_required` | Refresh token hết hạn hoặc bị thu hồi, cần liên kết lại |

Duyệt hoặc từ chối yêu cầu thưởng là API admin; dùng Swagger của backend với tài khoản admin.

## Kiểm tra

Chạy `npm test`, `npm run lint`, `npx tsc --noEmit` và `npm run build`. `tests/tiktok.test.mjs` kiểm tra URL authorize và challenge hex, cookie state, callback từ chối state sai, body gửi backend, lỗi backend và whitelist của proxy. Test dùng backend giả; lần liên kết thật cần app Sandbox và tài khoản trong Target users.

Tài liệu TikTok: [Login Kit for Desktop](https://developers.tiktok.com/doc/login-kit-desktop), [User access token](https://developers.tiktok.com/doc/oauth-user-access-token-management).
