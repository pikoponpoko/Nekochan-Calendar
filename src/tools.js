// MCP tools for editing the festival data. Every edit is logged and can be undone.
import { loadData, loadPriv, saveData, undoLast } from "./data.js";

const COLS = ["name", "deadline", "deadline_part", "festival_month", "fee_text", "fee", "star", "academy", "country", "memo", "url", "entry"];
const DICT = { aliases: "ALIAS", city: "CITY", about: "ABOUT", sns: "SNS", jpn: "JPN", prize: "PRIZE", recommend: "REC", newnew: "NWN", yamamura: "YAMA", why: "WHY", hospitality: "HOSP", fee_tiers: "TIER", premiere: "PREM", materials: "NEED", family: "FAM" };
const FLAGS = { unijapan: "UNIJ", invited: "INV", major: "MAJOR", residency: "RES" };
const PRIV = { history: "HIST", why_private: "WHY" };
const SCENES = ["city", "desert", "lake", "mountain", "river", "sea", "snow"];
const REGIONS = ["me", "jp", "kr", "ea", "sea", "na", "sa", "we", "ch", "uk", "ee"];
const AREAS = ["日本", "アジア", "アフリカ", "中南米", "北米", "ヨーロッパ"];
const CURS = ["USD", "EUR", "GBP", "JPY"];

const S = (description, extra = {}) => ({ type: "string", description, ...extra });
const NUL = t => ({ anyOf: [t, { type: "null" }] });
const FIELDS = {
  deadline: S("締切の年月 YYYY-MM", { pattern: "^\\d{4}-\\d{2}$" }),
  deadline_part: S("締切の時期。初・上旬・中旬・下旬・末、または「〜6月」のような範囲。空文字は不明"),
  festival_month: NUL(S("開催の年月 YYYY-MM。不明なら null", { pattern: "^\\d{4}-\\d{2}$" })),
  fee_text: S("応募料の表示（例「€13–23」「無料」「要確認」）"),
  fee: { description: "応募料の数値（fee_text も合わせて変える）。無料は 0、不明は null、有料は [通貨, 最小, 最大]（通貨は USD/EUR/GBP/JPY）", anyOf: [{ type: "number", enum: [0] }, { type: "null" }, { type: "array", prefixItems: [{ type: "string", enum: CURS }, { type: "number" }, { type: "number" }], minItems: 3, maxItems: 3 }] },
  star: { type: "boolean", description: "おすすめ（★）" },
  academy: { type: "boolean", description: "アカデミー賞公認" },
  country: S("国名（日本語）。複数国は「・」区切り"),
  memo: S("備考（応募条件など）"),
  url: S("公式サイトのURL"),
  entry: S("応募方法（例「公式サイトから」）。空文字可"),
  aliases: NUL(S("検索用の別表記（英語名・カタカナ読みなど、空白区切り）。新しい映画祭には必ず入れる")),
  city: NUL({ type: "array", description: "[都市名, 背景]。背景は " + SCENES.join("/"), prefixItems: [{ type: "string" }, { type: "string", enum: SCENES }], minItems: 2, maxItems: 2 }),
  about: NUL(S("映画祭の紹介文")),
  sns: NUL({ type: "object", description: "SNSのURL。キーは x/instagram/facebook/youtube/vimeo/bluesky/tiktok/linkedin", additionalProperties: { type: "string" } }),
  jpn: NUL(S("日本人の受賞・入選歴")),
  prize: NUL(S("受賞特典（賞金など）")),
  recommend: NUL(S("海外推薦の内容")),
  newnew: NUL(S("NeW NeW との関係")),
  yamamura: NUL(S("山村浩二の受賞歴")),
  why: NUL(S("応募をすすめる理由（公開）")),
  hospitality: NUL(S("入選時の宿泊・渡航支援")),
  fee_tiers: NUL({ type: "array", description: "段階料金 [[MM-DD, 金額], ...]（日付はその日まで）", items: { type: "array", prefixItems: [{ type: "string" }, { type: "number" }] } }),
  premiere: NUL({ type: "array", description: "プレミア条件 [範囲, 表示]。範囲は国名、\"city:映画祭名,...\"、または空文字", prefixItems: [{ type: "string" }, { type: "string" }] }),
  materials: NUL({ type: "array", description: "共通以外に必要な応募素材", items: { type: "string" } }),
  family: NUL(S("レジデンスの家族同伴の可否")),
  unijapan: { type: "boolean", description: "ユニジャパン助成の対象" },
  invited: { type: "boolean", description: "招待あり（入選で宿泊・渡航支援）" },
  major: { type: "boolean", description: "主要映画祭" },
  residency: { type: "boolean", description: "レジデンス（映画祭ではない）" },
  history: NUL({ type: "array", description: "非公開：参加歴 [行った年（空文字可）, 上映・受賞歴]", prefixItems: [{ type: "string" }, { type: "string" }] }),
  why_private: NUL(S("非公開：オーナーだけに見える「すすめる理由」（応募済みなど）")),
};

export const TOOLS = [
  { name: "list_festivals", description: "映画祭の一覧（名前・締切・開催・国・応募料）。query で名前・国・備考を絞り込み、month（YYYY-MM）で締切月を絞り込む",
    inputSchema: { type: "object", properties: { query: S("絞り込む語"), month: S("締切の年月 YYYY-MM") } }, annotations: { readOnlyHint: true } },
  { name: "get_festival", description: "映画祭1件の全項目", inputSchema: { type: "object", properties: { name: S("映画祭名") }, required: ["name"] }, annotations: { readOnlyHint: true } },
  { name: "update_festival", description: "映画祭の項目を変更する。changes には変える項目だけを入れる。null を入れた項目は削除。名前を変えるときは new_name",
    inputSchema: { type: "object", properties: { name: S("映画祭名"), new_name: S("新しい名前"), changes: { type: "object", properties: FIELDS, additionalProperties: false } }, required: ["name"] } },
  { name: "add_festival", description: "映画祭を追加する",
    inputSchema: { type: "object", properties: { name: S("映画祭名"), ...FIELDS }, required: ["name", "deadline", "country", "url"], additionalProperties: false } },
  { name: "delete_festival", description: "映画祭を削除する", inputSchema: { type: "object", properties: { name: S("映画祭名") }, required: ["name"] }, annotations: { destructiveHint: true } },
  { name: "set_country", description: "国の国旗コード・地域・エリアを設定する（新しい国の映画祭を足すとき）",
    inputSchema: { type: "object", properties: { country: S("国名（日本語）"), flag: S("国旗の ISO 3166-1 alpha-2 コード（小文字）。国旗画像がない国は表示されない"), region: S("費用の地域: " + REGIONS.join("/"), { enum: REGIONS }), area: S("絞り込みのエリア", { enum: AREAS }) }, required: ["country"] } },
  { name: "recent_changes", description: "最近の変更履歴", inputSchema: { type: "object", properties: {} }, annotations: { readOnlyHint: true } },
  { name: "undo_last_change", description: "直前の変更を取り消す", inputSchema: { type: "object", properties: {} } },
];

const fmtFee = r => r[4] || (r[5] === 0 ? "無料" : "要確認");
const line = r => `${r[0]}｜締切 ${r[1]}${r[2] ? " " + r[2] : ""}｜開催 ${r[3] || "未定"}｜${r[8]}｜${fmtFee(r)}`;
const find = (data, name) => {
  const n = String(name || "").trim();
  let i = data.D.findIndex(r => r[0] === n);
  if (i < 0) { const lc = n.toLowerCase(); const c = data.D.map((r, j) => [r, j]).filter(([r]) => r[0].toLowerCase().includes(lc)); if (c.length === 1) i = c[0][1]; else if (c.length > 1) throw new Error(`「${n}」に当てはまる映画祭が複数あります：${c.map(([r]) => r[0]).join("、")}`); }
  if (i < 0) throw new Error(`「${n}」は見つかりません。list_festivals で名前を確認してください`);
  return i;
};

function view(data, priv, i) {
  const r = data.D[i], n = r[0], o = {};
  COLS.forEach((c, k) => { o[c] = r[k]; });
  o.star = !!r[6]; o.academy = !!r[7];
  for (const [f, K] of Object.entries(DICT)) if (data[K][n] != null) o[f] = data[K][n];
  for (const [f, K] of Object.entries(FLAGS)) o[f] = data[K].includes(n);
  if (priv.HIST[n]) o.history = priv.HIST[n];
  if (priv.WHY[n]) o.why_private = priv.WHY[n];
  return o;
}

function check(f, v) {
  const bad = m => { throw new Error(`${f}: ${m}`); };
  if (v === null) return;
  switch (f) {
    case "deadline": if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(v)) bad("YYYY-MM で指定"); break;
    case "festival_month": if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(v)) bad("YYYY-MM か null で指定"); break;
    case "fee": if (!(v === 0 || (Array.isArray(v) && v.length === 3 && CURS.includes(v[0]) && typeof v[1] === "number" && typeof v[2] === "number" && v[1] <= v[2]))) bad("0・null・[通貨, 最小, 最大] のどれか"); break;
    case "star": case "academy": case "unijapan": case "invited": case "major": case "residency": if (typeof v !== "boolean") bad("true か false"); break;
    case "city": if (!(Array.isArray(v) && v.length === 2 && typeof v[0] === "string" && SCENES.includes(v[1]))) bad(`[都市名, ${SCENES.join("/")}]`); break;
    case "sns": if (typeof v !== "object" || Array.isArray(v) || Object.values(v).some(x => typeof x !== "string")) bad("{種類: URL}"); break;
    case "fee_tiers": if (!Array.isArray(v) || v.some(t => !Array.isArray(t) || !/^\d{2}-\d{2}$/.test(t[0]) || typeof t[1] !== "number")) bad("[[MM-DD, 金額], ...]"); break;
    case "premiere": case "history": if (!(Array.isArray(v) && v.length === 2 && v.every(x => typeof x === "string"))) bad("[文字列, 文字列]"); break;
    case "materials": if (!Array.isArray(v) || v.some(x => typeof x !== "string")) bad("文字列の配列"); break;
    case "url": if (!/^https?:\/\/\S+$/.test(v)) bad("http(s) のURL"); break;
    default: if (!(f in FIELDS)) bad("この項目はありません"); if (typeof v !== "string") bad("文字列");
  }
}

function apply(data, priv, i, changes) {
  const r = data.D[i], n = r[0];
  for (const [f, v] of Object.entries(changes)) {
    check(f, v);
    const k = COLS.indexOf(f);
    if (k > 0) {
      if (v === null && !["festival_month", "fee"].includes(f)) throw new Error(`${f} は削除できません`);
      r[k] = f === "star" || f === "academy" ? (v ? 1 : 0) : v;
    } else if (DICT[f]) { if (v === null) delete data[DICT[f]][n]; else data[DICT[f]][n] = v; }
    else if (FLAGS[f]) { const a = data[FLAGS[f]], has = a.includes(n); if (v && !has) a.push(n); if (!v && has) a.splice(a.indexOf(n), 1); }
    else if (PRIV[f]) { if (v === null) delete priv[PRIV[f]][n]; else priv[PRIV[f]][n] = v; }
  }
}

function rename(data, priv, i, to) {
  const from = data.D[i][0];
  if (!to || to === from) return;
  if (data.D.some(r => r[0] === to)) throw new Error(`「${to}」はすでにあります`);
  data.D[i][0] = to;
  for (const K of [...Object.values(DICT), ...Object.values(PRIV)]) {
    for (const obj of [data[K], priv[K]]) if (obj && from in obj) { obj[to] = obj[from]; delete obj[from]; }
  }
  for (const K of Object.values(FLAGS)) { const a = data[K], j = a.indexOf(from); if (j >= 0) a[j] = to; }
}

const sortD = data => data.D.sort((a, b) => a[1].localeCompare(b[1]));
const diff = (a, b) => Object.keys({ ...a, ...b }).filter(k => JSON.stringify(a[k]) !== JSON.stringify(b[k])).map(k => `${k}: ${JSON.stringify(a[k] ?? null)} → ${JSON.stringify(b[k] ?? null)}`).join("\n");

export async function callTool(env, p, name, a) {
  const data = await loadData(env, p);
  const priv = await loadPriv(env, p);
  switch (name) {
    case "list_festivals": {
      const q = String(a.query || "").toLowerCase();
      const rows = data.D.filter(r => (!a.month || r[1] === a.month) && (!q || [r[0], r[8], r[9], r[4]].join(" ").toLowerCase().includes(q)));
      return rows.length ? `${rows.length}件\n` + rows.map(line).join("\n") : "該当なし";
    }
    case "get_festival": return JSON.stringify(view(data, priv, find(data, a.name)), null, 1);
    case "update_festival": {
      const i = find(data, a.name);
      const before = view(data, priv, i);
      apply(data, priv, i, a.changes || {});
      rename(data, priv, i, a.new_name && String(a.new_name).trim());
      const after = view(data, priv, i);
      const d = diff(before, after);
      if (!d) return "変更なし";
      sortD(data);
      await saveData(env, p, data, priv, { op: "update", name: after.name, diff: d });
      return `「${after.name}」を変更しました\n${d}`;
    }
    case "add_festival": {
      const n = String(a.name || "").trim();
      if (!n) throw new Error("name が必要です");
      if (data.D.some(r => r[0] === n)) throw new Error(`「${n}」はすでにあります`);
      data.D.push([n, "", "", null, "要確認", null, 0, 0, "", "", "", ""]);
      const i = data.D.length - 1;
      const { name: _, ...rest } = a;
      apply(data, priv, i, rest);
      const after = view(data, priv, i);
      sortD(data);
      const miss = !data.FLAGC[String(after.country).split("・")[0]] ? `\n国「${after.country}」の国旗・地域が未設定です。set_country で設定できます` : "";
      await saveData(env, p, data, priv, { op: "add", name: n });
      return `「${n}」を追加しました\n${line(data.D.find(r => r[0] === n))}${miss}`;
    }
    case "delete_festival": {
      const i = find(data, a.name);
      const n = data.D[i][0];
      data.D.splice(i, 1);
      for (const K of Object.values(DICT)) delete data[K][n];
      for (const K of Object.values(FLAGS)) { const j = data[K].indexOf(n); if (j >= 0) data[K].splice(j, 1); }
      for (const K of Object.values(PRIV)) delete priv[K][n];
      await saveData(env, p, data, priv, { op: "delete", name: n });
      return `「${n}」を削除しました（undo_last_change で戻せます）`;
    }
    case "set_country": {
      const c = String(a.country || "").trim();
      if (!c) throw new Error("country が必要です");
      if (a.flag != null && !/^[a-z]{2}$/.test(a.flag)) throw new Error("flag は小文字2文字");
      if (a.region != null && !REGIONS.includes(a.region)) throw new Error("region: " + REGIONS.join("/"));
      if (a.area != null && !AREAS.includes(a.area)) throw new Error("area: " + AREAS.join("/"));
      if (a.flag) data.FLAGC[c] = a.flag;
      if (a.region) data.REGION[c] = a.region;
      if (a.area) { if (a.area === "ヨーロッパ") delete data.AREA[c]; else data.AREA[c] = a.area; }
      await saveData(env, p, data, null, { op: "country", name: c });
      return `「${c}」：国旗 ${data.FLAGC[c] || "なし"}・地域 ${data.REGION[c] || "未設定"}・エリア ${data.AREA[c] || "ヨーロッパ"}`;
    }
    case "recent_changes": {
      const log = (await env.SYNC.get(p + "cal:log", "json")) || [];
      if (!log.length) return "変更履歴はありません";
      const t = x => new Date(x).toLocaleString("ja-JP", { timeZone: "Asia/Tokyo" });
      return log.slice(0, 20).map(e => `${t(e.t)} ${{ update: "変更", add: "追加", delete: "削除", country: "国" }[e.op] || e.op}：${e.name}${e.diff ? "\n  " + e.diff.replace(/\n/g, "\n  ") : ""}`).join("\n");
    }
    case "undo_last_change": {
      const e = await undoLast(env, p);
      return e ? `取り消しました：${e.op} ${e.name}` : "取り消せる変更はありません";
    }
    default: throw new Error(`不明なツール: ${name}`);
  }
}
