import { createHash, randomBytes } from "node:crypto";

const ACCESS_COOKIE = "mangix_access_token";
const OAUTH_COOKIE = "mangix_tiktok_oauth";
const OAUTH_MAX_AGE = 600;
const AUTHORIZE_URL = "https://www.tiktok.com/v2/auth/authorize/";
const SCOPES = "user.info.basic,video.list";
const CALLBACK_PATH = "/tiktok/callback";
const RESULT_PATH = "/tiktok";
const UPSTREAM_TIMEOUT_MS = 30_000;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

type Result = { status: number; body: unknown };

function json(body: unknown, status = 200): Response {
  return Response.json(body, {
    status,
    headers: { "Cache-Control": "no-store" },
  });
}

function cookie(name: string, value: string, maxAge: number): string {
  return `${name}=${encodeURIComponent(value)}; Path=/; HttpOnly; SameSite=Lax${process.env.NODE_ENV === "production" ? "; Secure" : ""}; Max-Age=${maxAge}`;
}

function readCookies(request: Request): Map<string, string> {
  const values = new Map<string, string>();
  for (const part of (request.headers.get("Cookie") ?? "").split(";")) {
    const separator = part.indexOf("=");
    if (separator < 0) continue;
    try {
      values.set(
        part.slice(0, separator).trim(),
        decodeURIComponent(part.slice(separator + 1).trim()),
      );
    } catch {
      continue;
    }
  }
  return values;
}

function sameOrigin(request: Request): boolean {
  return request.headers.get("Origin") === new URL(request.url).origin;
}

function object(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function redirect(location: URL, cookies: string[] = []): Response {
  const response = new Response(null, {
    status: 302,
    headers: { Location: location.toString(), "Cache-Control": "no-store" },
  });
  for (const value of cookies) response.headers.append("Set-Cookie", value);
  return response;
}

function resultUrl(request: Request, params: Record<string, string>): URL {
  const url = new URL(RESULT_PATH, request.url);
  for (const [key, value] of Object.entries(params)) {
    if (value) url.searchParams.set(key, value);
  }
  return url;
}

function field(body: unknown, key: string): string {
  if (!object(body)) return "";
  const value = body[key];
  if (typeof value === "string") return value;
  if (Array.isArray(value)) return value.join("; ");
  return "";
}

async function backend(
  request: Request,
  method: "GET" | "POST" | "DELETE",
  path: string,
  body?: unknown,
): Promise<Result> {
  const base = process.env.AUTH_API_URL?.replace(/\/+$/, "");
  if (!base)
    return { status: 503, body: { message: "AUTH_API_URL is not configured" } };
  const token = readCookies(request).get(ACCESS_COOKIE);
  if (!token) return { status: 401, body: { message: "Not signed in" } };
  try {
    const response = await fetch(`${base}${path}`, {
      method,
      headers: {
        Authorization: `Bearer ${token}`,
        ...(body === undefined ? {} : { "Content-Type": "application/json" }),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
      cache: "no-store",
      redirect: "error",
      signal: AbortSignal.timeout(UPSTREAM_TIMEOUT_MS),
    });
    const text = await response.text();
    let parsed: unknown = null;
    try {
      parsed = text ? JSON.parse(text) : null;
    } catch {
      parsed = { raw: text.slice(0, 2000) };
    }
    return { status: response.status, body: parsed };
  } catch {
    return { status: 503, body: { message: "Backend is unreachable" } };
  }
}

export function startTiktokLink(request: Request): Response {
  const clientKey = process.env.TIKTOK_CLIENT_KEY?.trim();
  const redirectUri = process.env.TIKTOK_REDIRECT_URI?.trim();
  if (!clientKey || !redirectUri)
    return redirect(
      resultUrl(request, { link: "failed", code: "frontend_not_configured" }),
    );
  let target: URL;
  try {
    target = new URL(redirectUri);
  } catch {
    return redirect(
      resultUrl(request, { link: "failed", code: "redirect_uri_mismatch" }),
    );
  }
  if (
    target.origin !== new URL(request.url).origin ||
    target.pathname !== CALLBACK_PATH ||
    target.search ||
    target.hash
  )
    return redirect(
      resultUrl(request, { link: "failed", code: "redirect_uri_mismatch" }),
    );
  if (!readCookies(request).get(ACCESS_COOKIE))
    return redirect(
      resultUrl(request, { link: "failed", code: "not_signed_in" }),
    );

  const state = randomBytes(24).toString("base64url");
  const verifier = randomBytes(48).toString("base64url");
  const authorize = new URL(AUTHORIZE_URL);
  authorize.search = new URLSearchParams({
    client_key: clientKey,
    response_type: "code",
    scope: SCOPES,
    redirect_uri: redirectUri,
    state,
    code_challenge: createHash("sha256").update(verifier).digest("hex"),
    code_challenge_method: "S256",
  }).toString();
  return redirect(authorize, [
    cookie(OAUTH_COOKIE, `${state}.${verifier}`, OAUTH_MAX_AGE),
  ]);
}

export async function finishTiktokLink(request: Request): Promise<Response> {
  const url = new URL(request.url);
  const [state, verifier] =
    readCookies(request).get(OAUTH_COOKIE)?.split(".") ?? [];
  const back = (params: Record<string, string>) =>
    redirect(resultUrl(request, params), [cookie(OAUTH_COOKIE, "", 0)]);

  if (!state || !verifier || url.searchParams.get("state") !== state)
    return back({ link: "failed", code: "state_mismatch" });
  const error = url.searchParams.get("error");
  if (error)
    return back({
      link: "failed",
      code: error,
      message: url.searchParams.get("error_description") ?? "",
    });
  const code = url.searchParams.get("code");
  if (!code) return back({ link: "failed", code: "missing_code" });

  const result = await backend(request, "POST", "/rewards/tiktok/account", {
    auth_code: code,
    code_verifier: verifier,
  });
  if (result.status === 200) return back({ link: "ok" });
  return back({
    link: "failed",
    status: String(result.status),
    code: field(result.body, "code"),
    message: field(result.body, "message"),
  });
}

function allowed(method: string, segments: string[]): boolean {
  const path = segments.join("/");
  if (method === "GET") return path === "account" || path === "videos";
  if (method === "DELETE") return path === "account";
  if (method === "POST")
    return (
      path === "videos" ||
      (segments.length === 3 &&
        segments[0] === "videos" &&
        UUID.test(segments[1]) &&
        segments[2] === "requests")
    );
  return false;
}

export async function tiktokProxy(
  request: Request,
  segments: string[],
): Promise<Response> {
  if (!allowed(request.method, segments))
    return json({ error: "Route is not allowed." }, 404);
  if (request.method !== "GET" && !sameOrigin(request))
    return json({ error: "Request origin is not allowed." }, 403);

  const path = `/rewards/tiktok/${segments.join("/")}`;
  if (request.method === "GET") {
    const query = new URLSearchParams();
    const source = new URL(request.url).searchParams;
    for (const key of ["page", "pageSize"]) {
      const value = source.get(key);
      if (value !== null) query.set(key, value);
    }
    const search = query.toString();
    const result = await backend(
      request,
      "GET",
      search ? `${path}?${search}` : path,
    );
    return json(result.body, result.status);
  }
  if (request.method === "DELETE") {
    const result = await backend(request, "DELETE", path);
    return json(result.body, result.status);
  }
  const body =
    segments.length === 1 ? await request.json().catch(() => ({})) : undefined;
  const result = await backend(request, "POST", path, body);
  return json(result.body, result.status);
}
