import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { createServer } from "node:http";
import { test } from "node:test";
import {
  finishTiktokLink,
  startTiktokLink,
  tiktokProxy,
} from "../src/lib/server/tiktok.ts";

const origin = "https://localhost:3000";
const callback = `${origin}/tiktok/callback`;
const signedIn = "mangix_access_token=access-jwt";
const videoId = "3f2b8c1e-5d4a-4b6f-9c2e-1a2b3c4d5e6f";

function withEnv(t, values) {
  const previous = {};
  for (const [key, value] of Object.entries(values)) {
    previous[key] = process.env[key];
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  t.after(() => {
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });
}

async function backend(t, respond = () => ({ status: 200, body: {} })) {
  const calls = [];
  const server = createServer(async (request, response) => {
    let text = "";
    for await (const chunk of request) text += chunk;
    const call = {
      method: request.method,
      path: request.url,
      headers: request.headers,
      body: text ? JSON.parse(text) : null,
    };
    calls.push(call);
    const result = respond(call);
    response.writeHead(result.status, { "Content-Type": "application/json" });
    response.end(JSON.stringify(result.body));
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  withEnv(t, {
    AUTH_API_URL: `http://127.0.0.1:${server.address().port}/api`,
  });
  t.after(async () => {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  });
  return calls;
}

const start = (cookie = signedIn) =>
  startTiktokLink(
    new Request(`${origin}/api/tiktok/authorize`, {
      headers: { Cookie: cookie },
    }),
  );

const location = (response) => new URL(response.headers.get("Location"));

const oauthCookie = (response) =>
  response.headers
    .getSetCookie()
    .find((value) => value.startsWith("mangix_tiktok_oauth="));

const finish = (query, cookie) =>
  finishTiktokLink(
    new Request(`${callback}?${new URLSearchParams(query)}`, {
      headers: { Cookie: cookie },
    }),
  );

async function linkCookie(t) {
  withEnv(t, {
    TIKTOK_CLIENT_KEY: "client-key",
    TIKTOK_REDIRECT_URI: callback,
  });
  const response = await start();
  const raw = oauthCookie(response).split(";")[0];
  const [state, verifier] = decodeURIComponent(raw.split("=")[1]).split(".");
  return { cookie: `${signedIn}; ${raw}`, state, verifier };
}

test("authorize redirects to TikTok with PKCE using the hex SHA-256 challenge", async (t) => {
  withEnv(t, {
    TIKTOK_CLIENT_KEY: "client-key",
    TIKTOK_REDIRECT_URI: callback,
  });
  const response = await start();

  assert.equal(response.status, 302);
  const target = location(response);
  assert.equal(
    `${target.origin}${target.pathname}`,
    "https://www.tiktok.com/v2/auth/authorize/",
  );
  const params = target.searchParams;
  assert.equal(params.get("client_key"), "client-key");
  assert.equal(params.get("response_type"), "code");
  assert.equal(params.get("scope"), "user.info.basic,video.list");
  assert.equal(params.get("redirect_uri"), callback);
  assert.equal(params.get("code_challenge_method"), "S256");

  const saved = oauthCookie(response);
  assert.match(saved, /HttpOnly/);
  assert.match(saved, /Max-Age=600/);
  const [state, verifier] = decodeURIComponent(
    saved.split(";")[0].split("=")[1],
  ).split(".");
  assert.equal(params.get("state"), state);
  assert.match(verifier, /^[A-Za-z0-9_-]{43,128}$/);
  assert.equal(
    params.get("code_challenge"),
    createHash("sha256").update(verifier).digest("hex"),
  );
});

test("authorize reports missing config, a foreign redirect URI and a missing session without contacting TikTok", async (t) => {
  withEnv(t, { TIKTOK_CLIENT_KEY: undefined, TIKTOK_REDIRECT_URI: callback });
  assert.equal(
    location(await start()).searchParams.get("code"),
    "frontend_not_configured",
  );

  process.env.TIKTOK_CLIENT_KEY = "client-key";
  for (const uri of [
    "https://localhost:4000/tiktok/callback",
    `${origin}/tiktok/callback/`,
    `${callback}?x=1`,
    "not a url",
  ]) {
    process.env.TIKTOK_REDIRECT_URI = uri;
    const response = await start();
    assert.equal(location(response).origin, origin);
    assert.equal(
      location(response).searchParams.get("code"),
      "redirect_uri_mismatch",
    );
    assert.equal(oauthCookie(response), undefined);
  }

  process.env.TIKTOK_REDIRECT_URI = callback;
  assert.equal(
    location(await start("")).searchParams.get("code"),
    "not_signed_in",
  );
});

test("callback refuses a wrong or missing state without calling the backend", async (t) => {
  const calls = await backend(t);
  const { cookie } = await linkCookie(t);

  for (const [query, jar] of [
    [{ code: "c", state: "other" }, cookie],
    [{ code: "c", state: "x" }, signedIn],
  ]) {
    const response = await finish(query, jar);
    assert.equal(location(response).pathname, "/tiktok");
    assert.equal(location(response).searchParams.get("code"), "state_mismatch");
    assert.match(oauthCookie(response), /Max-Age=0/);
  }
  assert.equal(calls.length, 0);
});

test("callback passes a TikTok denial through without calling the backend", async (t) => {
  const calls = await backend(t);
  const { cookie, state } = await linkCookie(t);

  const response = await finish(
    { error: "access_denied", error_description: "User cancelled", state },
    cookie,
  );

  const params = location(response).searchParams;
  assert.equal(params.get("link"), "failed");
  assert.equal(params.get("code"), "access_denied");
  assert.equal(params.get("message"), "User cancelled");
  assert.equal(calls.length, 0);
});

test("callback links through the backend with the decoded code and the stored verifier", async (t) => {
  const calls = await backend(t, () => ({
    status: 200,
    body: { status: "success", statusCode: 200, data: {} },
  }));
  const { cookie, state, verifier } = await linkCookie(t);

  const response = await finish({ code: "abc*def!", state }, cookie);

  assert.equal(location(response).searchParams.get("link"), "ok");
  assert.match(oauthCookie(response), /Max-Age=0/);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].method, "POST");
  assert.equal(calls[0].path, "/api/rewards/tiktok/account");
  assert.equal(calls[0].headers.authorization, "Bearer access-jwt");
  assert.deepEqual(calls[0].body, {
    auth_code: "abc*def!",
    code_verifier: verifier,
  });
});

test("callback reports the backend status, code and message", async (t) => {
  await backend(t, () => ({
    status: 409,
    body: {
      statusCode: 409,
      code: "tiktok_account_taken",
      message: "Taken",
    },
  }));
  const { cookie, state } = await linkCookie(t);

  const params = location(
    await finish({ code: "c", state }, cookie),
  ).searchParams;

  assert.equal(params.get("link"), "failed");
  assert.equal(params.get("status"), "409");
  assert.equal(params.get("code"), "tiktok_account_taken");
  assert.equal(params.get("message"), "Taken");
});

test("proxy forwards only the TikTok user routes with the session token", async (t) => {
  const calls = await backend(t, (call) => ({
    status: call.method === "DELETE" ? 403 : 200,
    body: { path: call.path, code: "tiktok_not_linked" },
  }));
  const proxy = (method, path, init = {}) =>
    tiktokProxy(
      new Request(`${origin}/api/tiktok/${path}`, {
        method,
        ...init,
        headers: { Cookie: signedIn, Origin: origin, ...init.headers },
      }),
      new URL(`${origin}/${path}`).pathname.slice(1).split("/"),
    );

  const list = await proxy("GET", "videos?page=2&pageSize=5&admin=1");
  assert.equal(list.status, 200);
  assert.equal(
    (await list.json()).path,
    "/api/rewards/tiktok/videos?page=2&pageSize=5",
  );

  const unlink = await proxy("DELETE", "account");
  assert.equal(unlink.status, 403);
  assert.equal((await unlink.json()).code, "tiktok_not_linked");

  await proxy("POST", "videos", {
    body: JSON.stringify({ url: "https://vm.tiktok.com/ZMabc/" }),
    headers: { "Content-Type": "application/json" },
  });
  await proxy("POST", `videos/${videoId}/requests`);

  assert.deepEqual(
    calls.map((call) => [call.method, call.path, call.body]),
    [
      ["GET", "/api/rewards/tiktok/videos?page=2&pageSize=5", null],
      ["DELETE", "/api/rewards/tiktok/account", null],
      [
        "POST",
        "/api/rewards/tiktok/videos",
        { url: "https://vm.tiktok.com/ZMabc/" },
      ],
      ["POST", `/api/rewards/tiktok/videos/${videoId}/requests`, null],
    ],
  );
  assert.ok(
    calls.every((call) => call.headers.authorization === "Bearer access-jwt"),
  );

  for (const [method, path] of [
    ["POST", "account"],
    ["GET", "videos/x/requests"],
    ["POST", "videos/not-a-uuid/requests"],
    ["DELETE", "videos"],
    ["GET", "../admin/rewards/tiktok-requests"],
  ]) {
    assert.equal((await proxy(method, path)).status, 404, `${method} ${path}`);
  }
  assert.equal(calls.length, 4);
});

test("proxy refuses cross-origin mutations", async (t) => {
  const calls = await backend(t);

  const response = await tiktokProxy(
    new Request(`${origin}/api/tiktok/account`, {
      method: "DELETE",
      headers: { Cookie: signedIn, Origin: "https://evil.example" },
    }),
    ["account"],
  );

  assert.equal(response.status, 403);
  assert.equal(calls.length, 0);
});
