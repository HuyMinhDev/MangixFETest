"use client";

import Link from "next/link";
import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type FormEvent,
} from "react";

type Account = {
  display_name: string | null;
  linked_at: string;
  relink_required: boolean;
};
type RewardRequest = {
  status: string;
  verified_like_count: number | null;
  reward_amount: number | null;
  reject_reason: string | null;
};
type Video = {
  id: string;
  video_id: string;
  url: string;
  rewarded: boolean;
  reward_amount: number | null;
  latest_request: RewardRequest | null;
};
type Call = {
  id: number;
  label: string;
  status: number;
  body: unknown;
  at: string;
};
type Banner = { ok: boolean; text: string };

const hints: Record<string, string> = {
  frontend_not_configured:
    "Thiếu TIKTOK_CLIENT_KEY hoặc TIKTOK_REDIRECT_URI trong .env.local của FE.",
  redirect_uri_mismatch:
    "TIKTOK_REDIRECT_URI của FE phải là <origin đang mở>/tiktok/callback, không có query hay #.",
  not_signed_in:
    "Chưa đăng nhập Mangix. Về trang chủ đăng nhập Google/Facebook trước.",
  state_mismatch:
    "State không khớp hoặc quá 10 phút. Bấm Liên kết TikTok lại từ trang này.",
  access_denied: "Bạn đã hủy hoặc từ chối quyền trên TikTok.",
  missing_code: "TikTok không trả code.",
  tiktok_auth_failed:
    "TikTok từ chối đổi code. Kiểm tra TIKTOK_REDIRECT_URI của backend khớp từng ký tự với FE và với Login Kit, client key/secret đúng bộ (sandbox hay production).",
  tiktok_scope_missing:
    "Thiếu scope. Bật user.info.basic và video.list trong app TikTok và đồng ý cả hai khi đăng nhập.",
  tiktok_account_taken:
    "Tài khoản TikTok này đã liên kết với user Mangix khác.",
  tiktok_request_pending:
    "Đang có yêu cầu chờ duyệt nên không đổi hoặc hủy liên kết được.",
  tiktok_requires_registration: "User khách không dùng được tính năng TikTok.",
  tiktok_unavailable:
    "Backend không gọi được TikTok (lỗi mạng hoặc TikTok 5xx).",
};

function describe(params: URLSearchParams): Banner | null {
  const link = params.get("link");
  if (!link) return null;
  if (link === "ok") return { ok: true, text: "Liên kết TikTok thành công." };
  const code = params.get("code") ?? "";
  const status = params.get("status");
  const message = params.get("message");
  const parts = [
    `Liên kết thất bại${status ? ` (HTTP ${status})` : ""}${code ? `: ${code}` : ""}.`,
    hints[code] ??
      (status === "500"
        ? "Backend lỗi 500. Nếu message là 'TikTok is not configured' thì backend thiếu TIKTOK_CLIENT_KEY, TIKTOK_CLIENT_SECRET, TIKTOK_REDIRECT_URI hoặc TIKTOK_TOKEN_KEY hợp lệ."
        : ""),
    message ? `Message: ${message}` : "",
  ];
  return { ok: false, text: parts.filter(Boolean).join(" ") };
}

function data<T>(body: unknown): T | null {
  if (typeof body !== "object" || body === null || !("data" in body))
    return null;
  return (body as { data: T }).data;
}

export default function TiktokPanel() {
  const [signedIn, setSignedIn] = useState<boolean | null>(null);
  const [account, setAccount] = useState<Account | null>(null);
  const [videos, setVideos] = useState<Video[]>([]);
  const [url, setUrl] = useState("");
  const [busy, setBusy] = useState(false);
  const [banner, setBanner] = useState<Banner | null>(null);
  const [calls, setCalls] = useState<Call[]>([]);
  const sequence = useRef(0);

  const call = useCallback(
    async (method: "GET" | "POST" | "DELETE", path: string, body?: object) => {
      let status = 0;
      let payload: unknown = null;
      try {
        const response = await fetch(`/api/tiktok/${path}`, {
          method,
          cache: "no-store",
          headers: body ? { "Content-Type": "application/json" } : undefined,
          body: body ? JSON.stringify(body) : undefined,
        });
        status = response.status;
        payload = await response.json().catch(() => null);
      } catch {
        payload = { message: "Không gọi được Next.js server." };
      }
      sequence.current += 1;
      const entry: Call = {
        id: sequence.current,
        label: `${method} /rewards/tiktok/${path}`,
        status,
        body: payload,
        at: new Date().toLocaleTimeString(),
      };
      setCalls((previous) => [entry, ...previous].slice(0, 30));
      return { status, payload };
    },
    [],
  );

  const reload = useCallback(async () => {
    const [accountResult, videosResult] = await Promise.all([
      call("GET", "account"),
      call("GET", "videos?page=1&pageSize=50"),
    ]);
    setAccount(
      accountResult.status === 200
        ? data<Account>(accountResult.payload)
        : null,
    );
    setVideos(
      videosResult.status === 200
        ? (data<{ items: Video[] }>(videosResult.payload)?.items ?? [])
        : [],
    );
  }, [call]);

  useEffect(() => {
    const result = describe(new URLSearchParams(window.location.search));
    if (result) window.history.replaceState(null, "", "/tiktok");
    fetch("/api/auth/session", { cache: "no-store" })
      .then((response) => {
        if (result) setBanner(result);
        setSignedIn(response.ok);
        if (response.ok) return reload();
      })
      .catch(() => {
        if (result) setBanner(result);
        setSignedIn(false);
      });
  }, [reload]);

  async function run(work: () => Promise<void>) {
    setBusy(true);
    try {
      await work();
    } finally {
      setBusy(false);
    }
  }

  function unlink() {
    return run(async () => {
      const { status, payload } = await call("DELETE", "account");
      setBanner(
        status === 200
          ? { ok: true, text: "Đã hủy liên kết." }
          : {
              ok: false,
              text: `Hủy liên kết thất bại (HTTP ${status}): ${(payload as { code?: string })?.code ?? ""}`,
            },
      );
      await reload();
    });
  }

  function register(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    return run(async () => {
      const { status, payload } = await call("POST", "videos", { url });
      setBanner(
        status === 200
          ? { ok: true, text: "Đăng ký video thành công." }
          : {
              ok: false,
              text: `Đăng ký video thất bại (HTTP ${status}): ${(payload as { code?: string })?.code ?? ""}`,
            },
      );
      if (status === 200) setUrl("");
      await reload();
    });
  }

  function requestReward(video: Video) {
    return run(async () => {
      const { status, payload } = await call(
        "POST",
        `videos/${video.id}/requests`,
      );
      setBanner(
        status === 200
          ? {
              ok: true,
              text: `Đã gửi yêu cầu thưởng cho video ${video.video_id}.`,
            }
          : {
              ok: false,
              text: `Gửi yêu cầu thất bại (HTTP ${status}): ${(payload as { code?: string })?.code ?? ""}`,
            },
      );
      await reload();
    });
  }

  if (signedIn === null)
    return <p className="p-8 text-sm">Đang kiểm tra phiên đăng nhập…</p>;

  if (!signedIn)
    return (
      <div className="p-8 space-y-3">
        <p>Bạn chưa đăng nhập Mangix.</p>
        <Link className="underline" href="/">
          Về trang chủ để đăng nhập Google/Facebook
        </Link>
      </div>
    );

  return (
    <div className="mx-auto w-full max-w-5xl space-y-6 p-6 text-sm">
      <header className="flex items-center justify-between">
        <h1 className="text-xl font-semibold">Test TikTok rewards</h1>
        <div className="flex gap-3">
          <button
            type="button"
            className="rounded border px-3 py-1"
            onClick={() => run(reload)}
            disabled={busy}
          >
            Tải lại
          </button>
          <Link className="rounded border px-3 py-1" href="/">
            Trang chủ
          </Link>
        </div>
      </header>

      {banner && (
        <div
          role="status"
          className={`rounded border p-3 ${banner.ok ? "border-green-600 bg-green-50" : "border-red-600 bg-red-50"}`}
        >
          {banner.text}
        </div>
      )}

      <section className="space-y-2 rounded border p-4">
        <h2 className="font-semibold">1. Tài khoản TikTok</h2>
        {account ? (
          <ul>
            <li>Tên TikTok: {account.display_name ?? "(không có)"}</li>
            <li>Liên kết lúc: {account.linked_at}</li>
            <li>
              Cần liên kết lại: {account.relink_required ? "có" : "không"}
            </li>
          </ul>
        ) : (
          <p>Chưa liên kết.</p>
        )}
        <div className="flex gap-3">
          <form method="get" action="/api/tiktok/authorize">
            <button
              type="submit"
              className="rounded bg-red-400 px-3 py-1 text-white"
              disabled={busy}
            >
              {account ? "Liên kết lại TikTok" : "Liên kết TikTok"}
            </button>
          </form>
          <button
            type="button"
            className="rounded border px-3 py-1"
            onClick={unlink}
            disabled={busy}
          >
            Hủy liên kết
          </button>
        </div>
      </section>

      <section className="space-y-2 rounded border p-4">
        <h2 className="font-semibold">2. Đăng ký video</h2>
        <form className="flex gap-3" onSubmit={register}>
          <input
            className="flex-1 rounded border px-2 py-1"
            value={url}
            onChange={(event) => setUrl(event.target.value)}
            placeholder="https://www.tiktok.com/@user/video/123... hoặc https://vm.tiktok.com/..."
          />
          <button
            type="submit"
            className="rounded bg-black px-3 py-1 text-white"
            disabled={busy}
          >
            Đăng ký
          </button>
        </form>
      </section>

      <section className="space-y-2 rounded border p-4">
        <h2 className="font-semibold">3. Video đã đăng ký ({videos.length})</h2>
        {videos.length === 0 && <p>Chưa có video.</p>}
        <ul className="space-y-2">
          {videos.map((video) => (
            <li
              key={video.id}
              className="flex items-center justify-between gap-3 rounded border p-2"
            >
              <div className="min-w-0">
                <a
                  className="block truncate underline"
                  href={video.url}
                  target="_blank"
                  rel="noreferrer"
                >
                  {video.video_id}
                </a>
                <span>
                  {video.rewarded
                    ? `Đã thưởng ${video.reward_amount} Coin`
                    : video.latest_request
                      ? `Yêu cầu gần nhất: ${video.latest_request.status}${video.latest_request.reject_reason ? ` (${video.latest_request.reject_reason})` : ""}`
                      : "Chưa gửi yêu cầu"}
                </span>
              </div>
              <button
                type="button"
                className="shrink-0 rounded border px-3 py-1"
                onClick={() => requestReward(video)}
                disabled={busy}
              >
                Gửi yêu cầu thưởng
              </button>
            </li>
          ))}
        </ul>
      </section>

      <section className="space-y-2 rounded border p-4">
        <h2 className="font-semibold">Response từ backend</h2>
        {calls.length === 0 && <p>Chưa có request.</p>}
        {calls.map((entry, index) => (
          <details key={entry.id} open={index === 0}>
            <summary className="cursor-pointer">
              {entry.at} · {entry.label} ·{" "}
              <span
                className={
                  entry.status === 200 ? "text-green-700" : "text-red-700"
                }
              >
                {entry.status || "network error"}
              </span>
            </summary>
            <pre className="overflow-x-auto rounded bg-gray-100 p-2 text-xs">
              {JSON.stringify(entry.body, null, 2)}
            </pre>
          </details>
        ))}
      </section>
    </div>
  );
}
