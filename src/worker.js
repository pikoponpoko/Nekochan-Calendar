// Festival data lives in KV (seeded from seed.json) and is injected into index.html at request time.
// The owner signs in with a password (PASS_HASH) to see private data (参加歴) and to edit through MCP.
// MCP clients such as Meta Muse connect with OAuth (/mcp), or with the API key (KEY_HASH) as a Bearer token.
import { OAuthProvider, AuthorizationError, CimdFetchError } from "@cloudflare/workers-oauth-provider";
import { loadData, loadPriv } from "./data.js";
import { TOOLS, callTool } from "./tools.js";

const PROD_HOST = "nekochan-calendar.pikoponpoko.workers.dev";
const SYNC_KEY = /^[0-9a-f]{64}$/;
const DAY = 86400;
const json = (b, s = 200, h = {}) => new Response(JSON.stringify(b), { status: s, headers: { "content-type": "application/json", "cache-control": "no-store", ...h } });
const enc = new TextEncoder();
const hex = b => [...new Uint8Array(b)].map(x => x.toString(16).padStart(2, "0")).join("");
const sha256 = async s => hex(await crypto.subtle.digest("SHA-256", enc.encode(s)));
const esc = s => String(s ?? "").replace(/[&<>"']/g, c => `&#${c.charCodeAt(0)};`);
// Preview versions share KV with production, so everything they write is kept apart.
export const pfx = url => (new URL(url).host === PROD_HOST ? "" : "pv:");

const SETS = new Set(["UNIJ", "INV", "MAJOR", "RES"]);
const js = v => JSON.stringify(v).replace(/</g, "\\u003c").replace(/\u2028/g, "\\u2028").replace(/\u2029/g, "\\u2029");
function dataScript(data, priv, owner) {
  const out = [];
  const why = owner ? { ...data.WHY, ...priv.WHY } : data.WHY;
  for (const [k, v] of Object.entries({ ...data, WHY: why, HIST: owner ? priv.HIST : {} })) {
    out.push(SETS.has(k) ? `const ${k}=new Set(${js(v)});` : `const ${k}=${js(v)};`);
  }
  out.push(`const OWNER=${owner ? "true" : "false"};`);
  return out.join("\n");
}

// ---------- owner session ----------
async function hmacKey(env, p) {
  let k = await env.SYNC.get(p + "auth:key");
  if (!k) { k = hex(crypto.getRandomValues(new Uint8Array(32))); await env.SYNC.put(p + "auth:key", k); }
  return crypto.subtle.importKey("raw", enc.encode(k), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
}
async function sign(env, p, s) { return hex(await crypto.subtle.sign("HMAC", await hmacKey(env, p), enc.encode(s))); }
const eq = (a, b) => { if (a.length !== b.length) return false; let r = 0; for (let i = 0; i < a.length; i++) r |= a.charCodeAt(i) ^ b.charCodeAt(i); return r === 0; };
export const checkPass = async (env, pass) => !!env.PASS_HASH && typeof pass === "string" && eq(await sha256(pass), env.PASS_HASH);
const checkKey = async (env, key) => !!env.KEY_HASH && typeof key === "string" && eq(await sha256(key), env.KEY_HASH);
async function sessionCookie(env, p) {
  const exp = Math.floor(Date.now() / 1000) + 365 * DAY;
  return `own=${exp}.${await sign(env, p, "own:" + exp)}; Path=/; Max-Age=${365 * DAY}; HttpOnly; Secure; SameSite=Lax`;
}
export async function isOwner(req, env) {
  const m = (req.headers.get("cookie") || "").match(/(?:^|;\s*)own=(\d+)\.([0-9a-f]{64})/);
  if (!m || +m[1] < Date.now() / 1000) return false;
  return eq(await sign(env, pfx(req.url), "own:" + m[1]), m[2]);
}
const bearer = req => (req.headers.get("authorization") || "").match(/^Bearer\s+(\S+)$/i)?.[1];
// Scheduled tasks send the owner password as a Bearer token (stored as a network secret on their environment).
const byKey = async (req, env) => { const b = bearer(req); return !!b && ((await checkKey(env, b)) || (await checkPass(env, b))); };

// ---------- plan sync (same protocol as /api/sync) ----------
async function syncStore(req, env, key) {
  if (req.method === "GET") {
    const v = await env.SYNC.get(key);
    return v ? new Response(v, { headers: { "content-type": "application/json", "cache-control": "no-store" } }) : json({ error: "not found" }, 404);
  }
  if (req.method === "PUT") {
    const body = await req.text();
    if (body.length > 200000) return json({ error: "too large" }, 413);
    let d;
    try { d = JSON.parse(body) } catch (e) { return json({ error: "bad json" }, 400) }
    if (!d || typeof d.t !== "number") return json({ error: "bad body" }, 400);
    const cur = await env.SYNC.get(key, "json");
    if (cur && cur.t > d.t) return json(cur, 409);
    await env.SYNC.put(key, body);
    return json({ ok: true, t: d.t });
  }
  return json({ error: "method" }, 405);
}

// ---------- pages ----------
const PAGE_CSS = `body{margin:0;font:14px/1.5 "Noto Sans JP",system-ui,sans-serif;background:#fff;color:#1d1d1f;display:grid;place-items:center;min-height:100vh;user-select:none;-webkit-user-select:none}
form{width:min(320px,90vw);display:grid;gap:8px}h1{font-size:16px;margin:0 0 4px}p{margin:0;color:#555;font-size:13px}
input{font:inherit;padding:8px 10px;border:1px solid #ccc;border-radius:6px;user-select:text;-webkit-user-select:text}
button{font:inherit;padding:8px 10px;border-radius:6px;border:1px solid #1d1d1f;background:#1d1d1f;color:#fff;cursor:pointer}
button.no{background:#fff;color:#1d1d1f}.row{display:flex;gap:8px}.row button{flex:1}.err{color:#c62828}
@media(prefers-color-scheme:dark){body{background:#111;color:#eee}input{background:#1c1c1e;color:#eee;border-color:#444}button{background:#eee;color:#111;border-color:#eee}button.no{background:#111;color:#eee}p{color:#aaa}}`;
const page = (title, body, headers = {}) => new Response(`<!doctype html><html lang="ja"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${esc(title)}</title><style>${PAGE_CSS}</style>${body}</html>`, { headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store", "x-frame-options": "DENY", ...headers } });

async function authorize(req, env) {
  const oauth = env.OAUTH_PROVIDER;
  try {
    if (req.method === "GET") {
      const ar = await oauth.parseAuthRequest(req);
      const d = await oauth.describeConsent(ar);
      const consent = await oauth.beginConsent(ar);
      const owner = await isOwner(req, env);
      const host = d.clientDomain ? `${esc(d.clientDomain)}` : esc(d.redirectHost);
      const html = `<form method="post"><h1>${esc(d.clientName)} にカレンダーの編集を許可</h1><p>接続先：${host}${d.redirectIsLoopback ? "（この端末のアプリ）" : ""}</p>
<input type="hidden" name="handle" value="${esc(consent.handle)}">${owner ? "" : `<input type="password" name="pass" placeholder="パスワード" autocomplete="current-password" required autofocus>`}
<div class="row"><button class="no" name="decision" value="deny" formnovalidate>拒否</button><button name="decision" value="approve">許可</button></div></form>`;
      const r = page("接続の許可", html);
      for (const [k, v] of consent.headers) if (k.toLowerCase() !== "content-type") r.headers.append(k, v);
      return r;
    }
    if (req.method === "POST") {
      const form = await req.formData();
      const handle = String(form.get("handle") || "");
      if (form.get("decision") !== "approve") {
        const denied = await oauth.denyConsent(req, handle);
        return new Response(null, { status: 302, headers: denied.headers });
      }
      if (!(await isOwner(req, env)) && !(await checkPass(env, form.get("pass")))) {
        await new Promise(r => setTimeout(r, 800));
        return page("接続の許可", `<form><h1>パスワードが違います</h1><p>接続をやり直してください。</p></form>`);
      }
      const approved = await oauth.approveConsent(req, handle, { scope: ["calendar"] });
      const { redirectTo } = await oauth.completeAuthorization({ request: approved.request, userId: "owner", metadata: {}, scope: ["calendar"], props: { owner: true } });
      approved.headers.set("Location", redirectTo);
      return new Response(null, { status: 302, headers: approved.headers });
    }
    return new Response("method", { status: 405 });
  } catch (e) {
    if (e instanceof AuthorizationError && e.redirectTo) return Response.redirect(e.redirectTo, 302);
    if (e instanceof AuthorizationError || e instanceof CimdFetchError) {
      return page("接続できません", `<form><h1>接続できません</h1><p>${esc(e instanceof AuthorizationError ? e.description : "接続元のアプリを確認できませんでした。")}</p></form>`);
    }
    throw e;
  }
}

// ---------- MCP (stateless Streamable HTTP, JSON responses) ----------
const MCP_VERSIONS = ["2026-07-28", "2025-11-25", "2025-06-18", "2025-03-26"];
async function mcp(req, env) {
  if (req.method === "GET" || req.method === "DELETE") return new Response(null, { status: 405, headers: { allow: "POST" } });
  if (req.method !== "POST") return new Response(null, { status: 405 });
  let msg;
  try { msg = await req.json() } catch (e) { return json({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "Parse error" } }, 400) }
  const one = async m => {
    if (!m || m.jsonrpc !== "2.0" || typeof m.method !== "string") return { jsonrpc: "2.0", id: m?.id ?? null, error: { code: -32600, message: "Invalid Request" } };
    if (m.id === undefined) return null; // notification
    const ok = result => ({ jsonrpc: "2.0", id: m.id, result });
    switch (m.method) {
      case "initialize": {
        const v = m.params?.protocolVersion;
        return ok({ protocolVersion: MCP_VERSIONS.includes(v) ? v : MCP_VERSIONS[0], capabilities: { tools: {} }, serverInfo: { name: "nekochan-calendar", version: "1.0.0" },
          instructions: "アニメーション映画祭の応募カレンダー。映画祭名は list_festivals の表記どおりに指定する。変更はすぐ公開ページに反映される。間違えたら undo_last_change で戻せる。" });
      }
      case "ping": return ok({});
      case "tools/list": return ok({ tools: TOOLS });
      case "tools/call": {
        try {
          const text = await callTool(env, pfx(req.url), m.params?.name, m.params?.arguments || {});
          return ok({ content: [{ type: "text", text }] });
        } catch (e) {
          return ok({ content: [{ type: "text", text: String(e.message || e) }], isError: true });
        }
      }
      default: return { jsonrpc: "2.0", id: m.id, error: { code: -32601, message: "Method not found" } };
    }
  };
  if (Array.isArray(msg)) {
    const r = (await Promise.all(msg.map(one))).filter(Boolean);
    return r.length ? json(r) : new Response(null, { status: 202 });
  }
  const r = await one(msg);
  return r ? json(r) : new Response(null, { status: 202 });
}

// ---------- app ----------
async function app(req, env, ctx) {
  const url = new URL(req.url);
  const p = pfx(req.url);
  const path = url.pathname;

  if (path === "/authorize") return authorize(req, env);

  const sm = path.match(/^\/api\/sync\/([^/]+)$/);
  if (sm) {
    if (!SYNC_KEY.test(sm[1])) return json({ error: "bad key" }, 400);
    return syncStore(req, env, sm[1]);
  }

  if (path === "/api/login" && req.method === "POST") {
    let pass = "";
    try { pass = (await req.json()).pass } catch (e) {}
    if (!(await checkPass(env, pass))) { await new Promise(r => setTimeout(r, 800)); return json({ error: "wrong" }, 401); }
    return json({ ok: true }, 200, { "set-cookie": await sessionCookie(env, p) });
  }
  if (path === "/api/logout" && req.method === "POST") return json({ ok: true }, 200, { "set-cookie": "own=; Path=/; Max-Age=0; HttpOnly; Secure; SameSite=Lax" });

  if (path.startsWith("/api/me/")) {
    if (!(await isOwner(req, env)) && !(await byKey(req, env))) return json({ error: "unauthorized" }, 401);
    if (path === "/api/me/plan") return syncStore(req, env, p + "cal:plan");
    if (path === "/api/me/gcal") return syncStore(req, env, p + "cal:gcal");
    if (path === "/api/me/data" && req.method === "GET") return json({ data: await loadData(env, p), priv: await loadPriv(env, p), log: (await env.SYNC.get(p + "cal:log", "json")) || [] });
    return json({ error: "not found" }, 404);
  }

  if (path === "/" || path === "/index.html") {
    const res = await env.ASSETS.fetch(new Request(new URL("/", url)));
    if (!res.ok) return res;
    const owner = await isOwner(req, env);
    const [data, priv] = await Promise.all([loadData(env, p), owner ? loadPriv(env, p) : null]);
    const html = (await res.text()).replace("/*@DATA@*/", () => dataScript(data, priv, owner));
    return new Response(html, { headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store", vary: "Cookie" } });
  }
  return env.ASSETS.fetch(req);
}

const providers = new Map();
function provider(origin) {
  let pv = providers.get(origin);
  if (!pv) {
    pv = new OAuthProvider({
      apiRoute: "/mcp",
      apiHandler: { fetch: (req, env) => mcp(req, env) },
      defaultHandler: { fetch: app },
      authorizeEndpoint: "/authorize",
      tokenEndpoint: "/oauth/token",
      clientRegistrationEndpoint: "/oauth/register",
      scopesSupported: ["calendar"],
      requiredScopes: ["calendar"],
      resourceMetadata: { resource: origin + "/mcp", authorization_servers: [origin], resource_name: "ねこちゃん応募カレンダー" },
      refreshTokenTTL: 365 * DAY,
      clientIdMetadataDocumentEnabled: true,
    });
    providers.set(origin, pv);
  }
  return pv;
}

export default {
  async fetch(req, env, ctx) {
    const url = new URL(req.url);
    // The API key also works directly as a Bearer token on /mcp (for clients without OAuth).
    if (url.pathname === "/mcp" && (await byKey(req, env))) return mcp(req, env);
    try {
      return await provider(url.origin).fetch(req, env, ctx);
    } catch (e) {
      if (pfx(req.url)) return new Response(String(e && e.stack || e), { status: 500 });
      throw e;
    }
  }
};
