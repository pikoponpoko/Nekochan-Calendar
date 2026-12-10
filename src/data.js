import SEED from "./seed.json";
const DAY = 86400;

export async function loadData(env, p) {
  const v = await env.SYNC.get(p + "cal:data", "json");
  return v ? v.data : structuredClone(SEED);
}
export async function loadPriv(env, p) {
  return (await env.SYNC.get(p + "cal:priv", "json")) || { HIST: {}, WHY: {} };
}
export async function saveData(env, p, data, priv, entry) {
  const t = Date.now();
  // Keep the state before this change so it can be undone.
  const prevData = await env.SYNC.get(p + "cal:data");
  const prevPriv = await env.SYNC.get(p + "cal:priv");
  await env.SYNC.put(`${p}cal:snap:${t}`, JSON.stringify({ data: prevData ? JSON.parse(prevData).data : SEED, priv: prevPriv ? JSON.parse(prevPriv) : null }), { expirationTtl: 180 * DAY });
  await env.SYNC.put(p + "cal:data", JSON.stringify({ t, data }));
  if (priv) await env.SYNC.put(p + "cal:priv", JSON.stringify(priv));
  const log = (await env.SYNC.get(p + "cal:log", "json")) || [];
  log.unshift({ t, ...entry });
  await env.SYNC.put(p + "cal:log", JSON.stringify(log.slice(0, 50)));
  return t;
}
export async function undoLast(env, p) {
  const log = (await env.SYNC.get(p + "cal:log", "json")) || [];
  const last = log[0];
  if (!last) return null;
  const snap = await env.SYNC.get(`${p}cal:snap:${last.t}`, "json");
  if (!snap) return null;
  await env.SYNC.put(p + "cal:data", JSON.stringify({ t: Date.now(), data: snap.data }));
  if (snap.priv) await env.SYNC.put(p + "cal:priv", JSON.stringify(snap.priv));
  else await env.SYNC.delete(p + "cal:priv");
  await env.SYNC.delete(`${p}cal:snap:${last.t}`);
  await env.SYNC.put(p + "cal:log", JSON.stringify(log.slice(1)));
  return last;
}

