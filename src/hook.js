// Hourly check (Cron Trigger). It starts the Claude routine only when something changed:
// - Atode (Dropbox /アプリ/Atode/atode.json) has new or edited clips that look festival-related
// - the 応募予定 list and the Google Calendar record (cal:gcal) no longer match
// Settings live in KV (p + "hook:cfg"), progress in p + "hook:state".
import { loadData } from "./data.js";

const DBX_APP_KEY = "83k9w84j8h7m2t4"; // Atode's Dropbox app (app folder /アプリ/Atode)
const DBX_PATH = "/atode.json";
const RELEVANT = /映画祭|フェスティバル|festival|\bfest\b|filmfreeway|festhome|shortfilmdepot|公募|応募|締切|〆切|募集|上映|助成|補助|コンペ|competition|residen|レジデンス|\bAIR\b|アニメ|animat|film|映画|短編|award|賞|grant|call for|submission/i;
const RETRY_MS = 24 * 3600e3;

const enc = new TextEncoder();
const b64url = b => btoa(String.fromCharCode(...new Uint8Array(b))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const rand = n => b64url(crypto.getRandomValues(new Uint8Array(n)));

export const getCfg = async (env, p) => (await env.SYNC.get(p + "hook:cfg", "json")) || {};
export const putCfg = (env, p, c) => env.SYNC.put(p + "hook:cfg", JSON.stringify(c));
export const getState = async (env, p) => (await env.SYNC.get(p + "hook:state", "json")) || {};
const putState = (env, p, s) => env.SYNC.put(p + "hook:state", JSON.stringify(s));

// ---------- Dropbox (PKCE without redirect: the user pastes the code) ----------
export async function dropboxAuthUrl(env, p) {
  const verifier = rand(48);
  await env.SYNC.put(p + "hook:pkce", verifier, { expirationTtl: 3600 });
  const challenge = b64url(await crypto.subtle.digest("SHA-256", enc.encode(verifier)));
  return "https://www.dropbox.com/oauth2/authorize?" + new URLSearchParams({ client_id: DBX_APP_KEY, response_type: "code", code_challenge: challenge, code_challenge_method: "S256", token_access_type: "offline" });
}
export async function dropboxFinish(env, p, code) {
  const verifier = await env.SYNC.get(p + "hook:pkce");
  if (!verifier) throw new Error("もう一度「Dropboxに接続」から始めてください");
  const r = await fetch("https://api.dropboxapi.com/oauth2/token", { method: "POST", body: new URLSearchParams({ code: code.trim(), grant_type: "authorization_code", code_verifier: verifier, client_id: DBX_APP_KEY }) });
  if (!r.ok) throw new Error("Dropboxの認証に失敗しました");
  const j = await r.json();
  await env.SYNC.delete(p + "hook:pkce");
  const cfg = await getCfg(env, p);
  cfg.dbx = { r: j.refresh_token, a: j.access_token, exp: Date.now() + j.expires_in * 1000 };
  await putCfg(env, p, cfg);
  // Start from now: clips edited before this were handled by the old hourly task.
  const st = await getState(env, p);
  st.atodeLast = Date.now(); delete st.atodeRev;
  await putState(env, p, st);
}
async function dbxToken(env, p, cfg) {
  const t = cfg.dbx;
  if (t.a && t.exp - 60000 > Date.now()) return t.a;
  const r = await fetch("https://api.dropboxapi.com/oauth2/token", { method: "POST", body: new URLSearchParams({ grant_type: "refresh_token", refresh_token: t.r, client_id: DBX_APP_KEY }) });
  if (!r.ok) throw new Error("Dropbox: 再接続が必要です (" + r.status + ")");
  const j = await r.json();
  t.a = j.access_token; t.exp = Date.now() + j.expires_in * 1000;
  await putCfg(env, p, cfg);
  return t.a;
}
const dbx = async (tok, url, init) => {
  const r = await fetch(url, { method: "POST", ...init, headers: { authorization: "Bearer " + tok, ...(init.headers || {}) } });
  if (!r.ok) throw new Error("Dropbox: " + r.status + " " + (await r.text()).slice(0, 120));
  return r;
};

// New or edited clips since the last check (secret / deleted / trashed ones are skipped).
async function atodeChanges(env, p, cfg, st) {
  if (!cfg.dbx) return null;
  const tok = await dbxToken(env, p, cfg);
  const meta = await (await dbx(tok, "https://api.dropboxapi.com/2/files/get_metadata", { headers: { "content-type": "application/json" }, body: JSON.stringify({ path: DBX_PATH }) })).json();
  if (meta.rev === st.atodeRev) return { clips: [] };
  const d = await (await dbx(tok, "https://content.dropboxapi.com/2/files/download", { headers: { "Dropbox-API-Arg": JSON.stringify({ path: DBX_PATH }) } })).json();
  const since = st.atodeLast || 0;
  let max = since;
  const out = [];
  for (const it of d.items || []) {
    if ((it.updatedAt || 0) <= since) continue;
    max = Math.max(max, it.updatedAt);
    if (it.secret || it.deleted || it.trashed) continue;
    const v = { title: it.title || "", text: it.text || "", url: it.url || "", tags: it.tags || [] };
    if (RELEVANT.test([v.title, v.text, v.url, v.tags.join(" ")].join("\n"))) out.push(v);
  }
  return { clips: out, rev: meta.rev, last: max };
}

// ---------- 応募予定 → Google Calendar ----------
const pad = n => String(n).padStart(2, "0");
export function deadlineDate(ym, part) {
  const [y, m] = ym.split("-").map(Number);
  const last = new Date(Date.UTC(y, m, 0)).getUTCDate();
  const day = part === "初" ? 1 : part === "上旬" ? 5 : part === "中旬" ? 15 : part === "下旬" ? 25 : (part || "").startsWith("末") ? last : 15;
  return `${y}-${pad(m)}-${pad(day)}`;
}
const todayJst = () => new Date(Date.now() + 9 * 3600e3).toISOString().slice(0, 10);

export async function gcalOps(env, p) {
  const [plan, gcal, data] = await Promise.all([env.SYNC.get(p + "cal:plan", "json"), env.SYNC.get(p + "cal:gcal", "json"), loadData(env, p)]);
  const items = gcal?.items || {};
  const status = plan?.status || {};
  const picked = new Set((plan?.picked || []).filter(n => status[n] !== "rejected"));
  const rows = new Map(data.D.map(r => [r[0], r]));
  const res = new Set(data.RES || []);
  const today = todayJst();
  const ops = [];
  for (const name of picked) {
    const r = rows.get(name);
    if (!r || !/^\d{4}-\d{2}$/.test(r[1])) continue;
    const date = deadlineDate(r[1], r[2]);
    const g = items[name];
    if (!g) { if (date >= today) ops.push({ op: "create", name, date, title: `締切：${name}${res.has(name) ? "（レジデンス）" : ""}`, url: r[10] || "" }); }
    else if (g.date !== date) ops.push({ op: "move", name, eventId: g.eventId, from: g.date, date });
  }
  for (const [name, g] of Object.entries(items)) if (!picked.has(name)) ops.push({ op: "delete", name, eventId: g.eventId, date: g.date });
  return ops;
}

// ---------- the check ----------
function fireText(clips, ops) {
  const out = [];
  if (clips.length) out.push("【1】Atode の新しい・変更されたクリップ（映画祭に関係しそうなものだけ）:\n" + JSON.stringify(clips, null, 1));
  if (ops.length) out.push("【2】Googleカレンダーの変更（op: create=作成 / move=日付変更 / delete=削除）:\n" + JSON.stringify(ops, null, 1));
  return out.join("\n\n");
}

export async function runCheck(env, p, { dry = false } = {}) {
  const cfg = await getCfg(env, p);
  const st = await getState(env, p);
  const result = { at: Date.now(), clips: 0, ops: 0, fired: false };
  const errs = [];
  let at = { clips: [] };
  try { at = (await atodeChanges(env, p, cfg, st)) || at } catch (e) { errs.push(String(e.message || e)) }
  try {
    const ops = await gcalOps(env, p);
    const sig = JSON.stringify(ops);
    // Calendar ops are sent again only when they change, or after a day if the routine did not apply them.
    const opsDue = ops.length > 0 && (sig !== st.opsSig || Date.now() - (st.opsAt || 0) > RETRY_MS);
    const clips = at.clips;
    result.clips = clips.length; result.ops = ops.length;
    const text = fireText(clips, opsDue ? ops : []);
    if (dry) return { ...result, text, error: errs.join(" / ") || undefined };
    if (text) {
      if (!cfg.routine?.url || !cfg.routine?.token) throw new Error("ルーティンが未設定");
      const r = await fetch(cfg.routine.url, { method: "POST", headers: { authorization: "Bearer " + cfg.routine.token, "anthropic-version": "2026-10-21", "content-type": "application/json" }, body: JSON.stringify({ text }) });
      if (!r.ok) throw new Error("ルーティン: " + r.status + " " + (await r.text()).slice(0, 160));
      result.fired = true;
      result.session = (await r.json()).claude_code_session_url;
      if (opsDue) { st.opsSig = sig; st.opsAt = Date.now(); }
    }
    if (!ops.length) delete st.opsSig;
    // Clips count as handled only once the routine got them (or there was nothing to send).
    if (at.rev) { st.atodeRev = at.rev; st.atodeLast = at.last; }
  } catch (e) { errs.push(String(e.message || e)) }
  if (errs.length) result.error = errs.join(" / ");
  if (!dry) { st.last = result; if (result.fired) st.lastFire = result; await putState(env, p, st); }
  return result;
}
