// Dakira API: one Netlify Function (v2) that serves everything under /api/*.
// Scoring runs here, so a trainee never receives the map points before submitting a route.
import pg from "pg";
import { getConnectionString } from "@netlify/database";
import crypto from "node:crypto";
import { computeRun, summarize, validateRoute, runsToCsv, csvToRuns } from "../../public/js/core.mjs";

export const config = { path: "/api/*" };

/* ------------------------------------------------------------------ errors and helpers */
class HttpError extends Error {
  constructor(status, message, extra) { super(message); this.status = status; this.extra = extra; }
}
const NO_STORE = { "cache-control": "no-store", "x-content-type-options": "nosniff" };
function json(status, obj, headers) {
  const h = new Headers({ "content-type": "application/json; charset=utf-8", ...NO_STORE });
  for (const [k, v] of Object.entries(headers || {})) for (const one of [].concat(v)) h.append(k, one);
  return new Response(JSON.stringify(obj), { status, headers: h });
}
const b64u = (buf) => Buffer.from(buf).toString("base64url");
const ALPHABET = "ABCDEFGHJKMNPQRSTUVWXYZ23456789";
function randomCode(n) { let s = ""; for (let i = 0; i < n; i++) s += ALPHABET[crypto.randomInt(ALPHABET.length)]; return s; }
const newId = (p) => p + crypto.randomBytes(8).toString("hex");
const num = (v) => (v == null ? null : Number(v));

/* ------------------------------------------------------------------ config */
function secret() {
  const s = process.env.SESSION_SECRET;
  if (!s || s.length < 32) throw new HttpError(500, "SESSION_SECRET חסר או קצר מ-32 תווים");
  return s;
}
function adminPassword() {
  const p = process.env.ADMIN_PASSWORD;
  if (!p || p.length < 8) throw new HttpError(500, "ADMIN_PASSWORD חסר או קצר מ-8 תווים");
  return p;
}
const insecureCookies = () => process.env.DEV_INSECURE_COOKIES === "1";

/* ------------------------------------------------------------------ tokens and cookies */
function sign(payload, ttlSec) {
  const body = b64u(JSON.stringify({ ...payload, exp: Math.floor(Date.now() / 1000) + ttlSec }));
  return body + "." + b64u(crypto.createHmac("sha256", secret()).update(body).digest());
}
function verify(token) {
  if (!token || typeof token !== "string") return null;
  const [body, sig] = token.split(".");
  if (!body || !sig) return null;
  const good = crypto.createHmac("sha256", secret()).update(body).digest();
  let given; try { given = Buffer.from(sig, "base64url"); } catch { return null; }
  if (given.length !== good.length || !crypto.timingSafeEqual(given, good)) return null;
  try {
    const p = JSON.parse(Buffer.from(body, "base64url").toString("utf8"));
    return p.exp > Date.now() / 1000 ? p : null;
  } catch { return null; }
}
function cookies(req) {
  const out = {};
  for (const part of (req.headers.get("cookie") || "").split(";")) {
    const i = part.indexOf("="); if (i < 0) continue;
    out[part.slice(0, i).trim()] = part.slice(i + 1).trim();
  }
  return out;
}
function setCookie(name, value, maxAge) {
  return `${name}=${value}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${maxAge}` + (insecureCookies() ? "" : "; Secure");
}
const ADMIN_COOKIE = "dakira_admin", TRAINEE_COOKIE = "dakira_trainee";
function requireAdmin(req) {
  const p = verify(cookies(req)[ADMIN_COOKIE]);
  if (!p || p.role !== "admin") throw new HttpError(401, "נדרשת כניסת מדריך");
}
function traineeFrom(req) {
  const p = verify(cookies(req)[TRAINEE_COOKIE]);
  return p && p.role === "trainee" ? p : null;
}
function requireTrainee(req) {
  const p = traineeFrom(req);
  if (!p) throw new HttpError(401, "נדרשת כניסה לתרגיל");
  return p;
}
function isAdmin(req) {
  const p = verify(cookies(req)[ADMIN_COOKIE]);
  return !!(p && p.role === "admin");
}
/* Cookies are SameSite=Strict; a custom header and an Origin check close the remaining gaps. */
function csrfCheck(req, url) {
  if (req.method === "GET" || req.method === "HEAD") return;
  if (req.headers.get("x-requested-with") !== "dakira") throw new HttpError(403, "בקשה לא מורשית");
  const origin = req.headers.get("origin");
  if (origin) { let o; try { o = new URL(origin); } catch { throw new HttpError(403, "בקשה לא מורשית"); } if (o.host !== url.host) throw new HttpError(403, "בקשה לא מורשית"); }
}

/* ------------------------------------------------------------------ database */
let pool, schemaReady;
function db() {
  if (!pool) {
    const names = ["NETLIFY_DB_URL", "DATABASE_URL", "NETLIFY_DATABASE_URL", "POSTGRES_URL", "NEON_DATABASE_URL", "NETLIFY_DATABASE_URL_UNPOOLED"];
    let url = names.map((n) => process.env[n]).find(Boolean);
    if (!url) { try { url = getConnectionString(); } catch {} }
    if (!url) throw new HttpError(500, "חסר חיבור למסד נתונים: הגדירו DATABASE_URL");
    const local = /@(localhost|127\.0\.0\.1)[:/]/.test(url);
    const ssl = local || /sslmode=/.test(url) ? undefined : { rejectUnauthorized: false };
    pool = new pg.Pool({ connectionString: url, ssl, max: 1, idleTimeoutMillis: 10000 });
  }
  return pool;
}
const SCHEMA = `
create table if not exists setups (
  id text primary key, name text not null, w int not null, h int not null,
  m_per_px double precision not null, north_offset double precision not null default 0,
  radius double precision not null default 50, points jsonb not null, geo jsonb,
  image bytea, image_type text, created_at timestamptz not null default now());
create table if not exists exercises (
  id text primary key, title text not null, code text not null unique,
  setup_id text not null references setups(id), status text not null default 'open',
  created_at timestamptz not null default now());
create table if not exists runs (
  id text primary key, exercise_id text not null references exercises(id) on delete cascade,
  trainee_name text not null, team text not null default '', unit text not null,
  seq jsonb not null, blocks jsonb not null, n int not null, hits int not null,
  mean_err double precision not null, max_err double precision not null,
  returned boolean not null, closure double precision, closure_ok boolean,
  mean_err_cum double precision not null, hits_cum int not null,
  created_at timestamptz not null default now());
create index if not exists runs_exercise_idx on runs (exercise_id, created_at desc);
create table if not exists attempts (
  id bigserial primary key, kind text not null, ip text not null, at timestamptz not null default now());
create index if not exists attempts_idx on attempts (kind, ip, at);
`;
async function q(text, params) {
  if (!schemaReady) schemaReady = db().query(SCHEMA).catch((e) => { schemaReady = null; throw e; });
  await schemaReady;
  return db().query(text, params);
}

/* ------------------------------------------------------------------ rate limiting */
function clientIp(req, context) {
  return (context && context.ip) || req.headers.get("x-nf-client-connection-ip") || (req.headers.get("x-forwarded-for") || "").split(",")[0].trim() || "unknown";
}
async function tooMany(kind, ip, limit, windowMin) {
  const r = await q("select count(*)::int as c from attempts where kind=$1 and ip=$2 and at > now() - ($3 || ' minutes')::interval", [kind, ip, String(windowMin)]);
  return r.rows[0].c >= limit;
}
async function recordFail(kind, ip) {
  await q("insert into attempts (kind, ip) values ($1,$2)", [kind, ip]);
  await q("delete from attempts where at < now() - interval '1 day'");
}

/* ------------------------------------------------------------------ body helpers */
async function readJson(req, maxBytes = 1_000_000) {
  const len = Number(req.headers.get("content-length") || 0);
  if (len > maxBytes) throw new HttpError(413, "הבקשה גדולה מדי");
  const text = await req.text();
  if (text.length > maxBytes) throw new HttpError(413, "הבקשה גדולה מדי");
  try { return JSON.parse(text); } catch { throw new HttpError(400, "גוף הבקשה אינו JSON תקין"); }
}
async function readBytes(req, maxBytes) {
  const len = Number(req.headers.get("content-length") || 0);
  if (len > maxBytes) throw new HttpError(413, "הקובץ גדול מדי");
  const buf = Buffer.from(await req.arrayBuffer());
  if (buf.length > maxBytes) throw new HttpError(413, "הקובץ גדול מדי");
  return buf;
}
function cleanText(v, label, max) {
  if (typeof v !== "string") throw new HttpError(400, label + " חסר");
  const t = v.trim().replace(/\s+/g, " ");
  if (!t) throw new HttpError(400, label + " חסר");
  if (t.length > max) throw new HttpError(400, label + " ארוך מדי");
  return t;
}
function sniffImage(buf) {
  if (buf.length > 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return "image/jpeg";
  if (buf.length > 8 && buf.slice(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return "image/png";
  if (buf.length > 12 && buf.slice(0, 4).toString() === "RIFF" && buf.slice(8, 12).toString() === "WEBP") return "image/webp";
  return null;
}

/* ------------------------------------------------------------------ row mappers */
function setupMeta(r) {
  return { id: r.id, name: r.name, w: r.w, h: r.h, mPerPx: r.m_per_px, northOffset: r.north_offset, radius: r.radius, points: r.points,
    hasImage: r.has_image !== undefined ? r.has_image : !!r.image_type, hasGeo: !!r.geo, createdAt: new Date(r.created_at).getTime() };
}
const SETUP_COLS = "id, name, w, h, m_per_px, north_offset, radius, points, geo, image_type, (image is not null) as has_image, created_at";
function runSummary(r) {
  return { id: r.id, exerciseId: r.exercise_id, exerciseTitle: r.exercise_title, exerciseCode: r.exercise_code, setupName: r.setup_name, name: r.trainee_name, team: r.team,
    unit: r.unit, n: r.n, hits: r.hits, meanErr: r.mean_err, maxErr: r.max_err, returned: r.returned, closure: r.closure, closureOk: r.closure_ok,
    meanErrCum: r.mean_err_cum, hitsCum: r.hits_cum, ts: new Date(r.created_at).getTime() };
}
const RUN_SELECT = `select r.*, e.title as exercise_title, e.code as exercise_code, s.name as setup_name
  from runs r join exercises e on e.id = r.exercise_id join setups s on s.id = e.setup_id`;

/* The payload a result screen needs: the run, the map with its points, and the exercise. */
async function runPayload(runId) {
  const r = await q(`${RUN_SELECT} where r.id = $1`, [runId]);
  if (!r.rows.length) throw new HttpError(404, "הציר לא נמצא");
  const row = r.rows[0];
  const ex = await q("select setup_id from exercises where id=$1", [row.exercise_id]);
  const s = await q(`select ${SETUP_COLS} from setups where id=$1`, [ex.rows[0].setup_id]);
  return { run: { ...runSummary(row), seq: row.seq, blocks: row.blocks }, setup: setupMeta(s.rows[0]) };
}

/* Scores a validated route against a setup and stores it. */
function scoreRun(setupRow, seq, blocks, unit) {
  const setup = { points: setupRow.points, mPerPx: setupRow.m_per_px, northOffset: setupRow.north_offset, radius: setupRow.radius };
  const known = new Set(setup.points.map((p) => String(p.n)));
  const unknown = [...new Set(seq.filter((n) => !known.has(n)))];
  if (unknown.length) throw new HttpError(422, "נקודות לא קיימות במפה: " + unknown.join(", "), { unknown });
  const res = computeRun(setup, seq, blocks, unit);
  return { sr: summarize(res, seq, "reset"), sc: summarize(res, seq, "cum") };
}
async function insertRun(id, exerciseId, name, team, unit, seq, blocks, score, createdAt) {
  const { sr, sc } = score;
  const r = await q(
    `insert into runs (id, exercise_id, trainee_name, team, unit, seq, blocks, n, hits, mean_err, max_err, returned, closure, closure_ok, mean_err_cum, hits_cum, created_at)
     values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17) on conflict (id) do nothing returning id`,
    [id, exerciseId, name, team, unit, JSON.stringify(seq), JSON.stringify(blocks), sr.n, sr.hits, sr.mean, sr.max, sr.returned, sr.closure, sr.closureOk, sc.mean, sc.hits,
      createdAt ? new Date(createdAt) : new Date()]);
  return r.rows.length === 1;
}

/* ------------------------------------------------------------------ routes */
const routes = [];
const route = (method, pattern, handler) => routes.push({ method, re: new RegExp("^" + pattern.replace(/:(\w+)/g, "(?<$1>[^/]+)") + "$"), handler });

/* ---- public and trainee */
route("POST", "/api/join", async (req, ctx) => {
  const ip = clientIp(req, ctx.context);
  if (await tooMany("join", ip, 10, 10)) throw new HttpError(429, "יותר מדי ניסיונות. נסו שוב בעוד כמה דקות");
  const body = await readJson(req, 10_000);
  const code = typeof body.code === "string" ? body.code.trim().toUpperCase().replace(/[\s-]/g, "") : "";
  const name = cleanText(body.name, "שם", 60);
  const team = typeof body.team === "string" && body.team.trim() ? cleanText(body.team, "צוות", 60) : "";
  const r = await q("select id, title, status from exercises where code=$1", [code]);
  if (!r.rows.length || r.rows[0].status !== "open") { await recordFail("join", ip); throw new HttpError(404, "קוד לא נכון או שהתרגיל סגור"); }
  const ex = r.rows[0];
  const token = sign({ role: "trainee", ex: ex.id, name, team }, 12 * 3600);
  return json(200, { exercise: { id: ex.id, title: ex.title }, name, team }, { "set-cookie": setCookie(TRAINEE_COOKIE, token, 12 * 3600) });
});

route("GET", "/api/health", async () => {
  const names = ["NETLIFY_DB_URL", "DATABASE_URL", "NETLIFY_DATABASE_URL", "POSTGRES_URL", "NEON_DATABASE_URL", "NETLIFY_DATABASE_URL_UNPOOLED"];
  const out = { dbVarFound: names.filter((n) => process.env[n]), adminPassword: (process.env.ADMIN_PASSWORD || "").length >= 8, sessionSecret: (process.env.SESSION_SECRET || "").length >= 32 };
  try { await q("select 1"); out.db = "ok"; } catch (e) { out.db = "error: " + String(e.message || e).slice(0, 120).replace(/postgres(ql)?:\/\/\S+/g, "***"); }
  return json(200, out);
});

route("GET", "/api/me", async (req) => {
  const t = traineeFrom(req);
  if (!t) throw new HttpError(401, "לא מחובר");
  const e = await q("select id, title, status, code from exercises where id=$1", [t.ex]);
  if (!e.rows.length) throw new HttpError(401, "התרגיל לא קיים");
  const runs = await q(`${RUN_SELECT} where r.exercise_id=$1 and r.trainee_name=$2 and r.team=$3 order by r.created_at desc limit 100`, [t.ex, t.name, t.team]);
  return json(200, { exercise: { id: e.rows[0].id, title: e.rows[0].title, status: e.rows[0].status }, name: t.name, team: t.team, runs: runs.rows.map(runSummary) });
});

route("POST", "/api/logout", async () => {
  return json(200, { ok: true }, { "set-cookie": [setCookie(TRAINEE_COOKIE, "", 0), setCookie(ADMIN_COOKIE, "", 0)] });
});

route("POST", "/api/runs", async (req) => {
  const t = requireTrainee(req);
  const body = await readJson(req, 200_000);
  const { seq, blocks, unit } = body;
  const bad = validateRoute(seq, blocks, unit);
  if (bad) throw new HttpError(400, bad);
  const ex = await q("select e.id, e.status, e.setup_id from exercises e where e.id=$1", [t.ex]);
  if (!ex.rows.length) throw new HttpError(404, "התרגיל לא קיים");
  if (ex.rows[0].status !== "open") throw new HttpError(403, "התרגיל נסגר");
  if ((await q("select count(*)::int as c from runs where exercise_id=$1 and trainee_name=$2 and team=$3 and created_at > now() - interval '1 minute'", [t.ex, t.name, t.team])).rows[0].c >= 10)
    throw new HttpError(429, "יותר מדי צירים בדקה האחרונה");
  const s = await q("select points, m_per_px, north_offset, radius from setups where id=$1", [ex.rows[0].setup_id]);
  const score = scoreRun(s.rows[0], seq, blocks, unit);
  const id = newId("r_");
  await insertRun(id, t.ex, t.name, t.team, unit, seq, blocks, score);
  return json(201, await runPayload(id));
});

route("GET", "/api/runs/mine", async (req) => {
  const t = requireTrainee(req);
  const runs = await q(`${RUN_SELECT} where r.exercise_id=$1 and r.trainee_name=$2 and r.team=$3 order by r.created_at desc limit 100`, [t.ex, t.name, t.team]);
  return json(200, { runs: runs.rows.map(runSummary) });
});

route("GET", "/api/runs/:id", async (req, ctx) => {
  const admin = isAdmin(req);
  if (!admin) {
    const t = requireTrainee(req);
    const r = await q("select exercise_id, trainee_name, team from runs where id=$1", [ctx.params.id]);
    if (!r.rows.length || r.rows[0].exercise_id !== t.ex || r.rows[0].trainee_name !== t.name || r.rows[0].team !== t.team) throw new HttpError(404, "הציר לא נמצא");
  }
  return json(200, await runPayload(ctx.params.id));
});

route("GET", "/api/image/:id", async (req, ctx) => {
  if (!isAdmin(req)) {
    const t = requireTrainee(req);
    // A trainee may see the map only for their own exercise, and only after submitting a route.
    const ok = await q(`select 1 from exercises e where e.id=$1 and e.setup_id=$2
      and exists (select 1 from runs r where r.exercise_id=e.id and r.trainee_name=$3 and r.team=$4)`, [t.ex, ctx.params.id, t.name, t.team]);
    if (!ok.rows.length) throw new HttpError(403, "המפה זמינה רק אחרי שליחת ציר");
  }
  const r = await q("select image, image_type from setups where id=$1", [ctx.params.id]);
  if (!r.rows.length || !r.rows[0].image) throw new HttpError(404, "אין תמונה");
  return new Response(r.rows[0].image, { status: 200, headers: { "content-type": r.rows[0].image_type, "cache-control": "private, max-age=3600", "x-content-type-options": "nosniff" } });
});

/* ---- admin: session */
route("POST", "/api/admin/login", async (req, ctx) => {
  const ip = clientIp(req, ctx.context);
  if (await tooMany("admin", ip, 5, 15)) throw new HttpError(429, "יותר מדי ניסיונות. נסו שוב בעוד 15 דקות");
  const body = await readJson(req, 5_000);
  const a = crypto.createHash("sha256").update(String(body.password || "")).digest();
  const b = crypto.createHash("sha256").update(adminPassword()).digest();
  if (!crypto.timingSafeEqual(a, b)) { await recordFail("admin", ip); throw new HttpError(401, "סיסמה שגויה"); }
  return json(200, { ok: true }, { "set-cookie": setCookie(ADMIN_COOKIE, sign({ role: "admin" }, 8 * 3600), 8 * 3600) });
});
route("POST", "/api/admin/logout", async () => json(200, { ok: true }, { "set-cookie": setCookie(ADMIN_COOKIE, "", 0) }));
route("GET", "/api/admin/me", async (req) => { requireAdmin(req); return json(200, { ok: true }); });

/* ---- admin: maps */
route("GET", "/api/admin/setups", async (req) => {
  requireAdmin(req);
  const r = await q(`select ${SETUP_COLS} from setups order by created_at desc`);
  return json(200, { setups: r.rows.map((x) => { const m = setupMeta(x); m.pointCount = m.points.length; delete m.points; return m; }) });
});
route("GET", "/api/admin/setups/:id", async (req, ctx) => {
  requireAdmin(req);
  const r = await q(`select ${SETUP_COLS} from setups where id=$1`, [ctx.params.id]);
  if (!r.rows.length) throw new HttpError(404, "המפה לא נמצאה");
  return json(200, { setup: { ...setupMeta(r.rows[0]), geo: r.rows[0].geo } });
});
route("POST", "/api/admin/setups", async (req) => {
  requireAdmin(req);
  const b = await readJson(req, 200_000);
  const name = cleanText(b.name, "שם המפה", 100);
  const w = Math.round(num(b.w)), h = Math.round(num(b.h));
  if (!(w > 0 && w <= 8000 && h > 0 && h <= 8000)) throw new HttpError(400, "גודל תמונה לא תקין");
  const mpp = num(b.mPerPx), radius = num(b.radius), off = num(b.northOffset ?? 0);
  if (!(mpp > 0 && isFinite(mpp))) throw new HttpError(400, "קנה מידה לא תקין");
  if (!(radius > 0 && radius <= 5000)) throw new HttpError(400, "רדיוס לא תקין");
  if (!isFinite(off)) throw new HttpError(400, "הטיית צפון לא תקינה");
  if (!Array.isArray(b.points) || b.points.length < 2 || b.points.length > 300) throw new HttpError(400, "צריך בין 2 ל-300 נקודות");
  const seen = new Set(), points = [];
  for (const p of b.points) {
    const n = typeof p.n === "string" ? p.n.trim() : "";
    if (!/^\S{1,12}$/.test(n)) throw new HttpError(400, "מספר נקודה לא תקין");
    if (seen.has(n)) throw new HttpError(400, "מספר נקודה כפול: " + n);
    if (!isFinite(p.x) || !isFinite(p.y)) throw new HttpError(400, "מיקום נקודה לא תקין");
    seen.add(n); points.push({ n, x: Number(p.x), y: Number(p.y) });
  }
  let geo = null;
  if (b.geo) {
    const ref = b.geo.ref;
    if (!Array.isArray(ref) || ref.length !== 2 || !ref.every((r) => ["x", "y", "e", "n"].every((k) => isFinite(r[k])))) throw new HttpError(400, "כיול נ.צ. לא תקין");
    geo = { ref: ref.map((r) => ({ x: +r.x, y: +r.y, e: +r.e, n: +r.n })) };
  }
  const id = newId("s_");
  await q("insert into setups (id,name,w,h,m_per_px,north_offset,radius,points,geo) values ($1,$2,$3,$4,$5,$6,$7,$8,$9)",
    [id, name, w, h, mpp, off, radius, JSON.stringify(points), geo ? JSON.stringify(geo) : null]);
  return json(201, { id });
});
route("PUT", "/api/admin/setups/:id/image", async (req, ctx) => {
  requireAdmin(req);
  const buf = await readBytes(req, 4_500_000);
  const type = sniffImage(buf);
  if (!type) throw new HttpError(400, "הקובץ חייב להיות JPEG, PNG או WebP");
  const r = await q("update setups set image=$2, image_type=$3 where id=$1 returning id", [ctx.params.id, buf, type]);
  if (!r.rows.length) throw new HttpError(404, "המפה לא נמצאה");
  return json(200, { ok: true });
});
route("DELETE", "/api/admin/setups/:id", async (req, ctx) => {
  requireAdmin(req);
  const used = await q("select count(*)::int as c from exercises where setup_id=$1", [ctx.params.id]);
  if (used.rows[0].c) throw new HttpError(409, "יש תרגילים שמשתמשים במפה. מחקו אותם קודם");
  await q("delete from setups where id=$1", [ctx.params.id]);
  return json(200, { ok: true });
});

/* ---- admin: exercises */
route("GET", "/api/admin/exercises", async (req) => {
  requireAdmin(req);
  const r = await q(`select e.id, e.title, e.code, e.status, e.created_at, e.setup_id, s.name as setup_name,
      (select count(*)::int from runs r where r.exercise_id=e.id) as run_count
    from exercises e join setups s on s.id=e.setup_id order by e.created_at desc`);
  return json(200, { exercises: r.rows.map((e) => ({ id: e.id, title: e.title, code: e.code, status: e.status, setupId: e.setup_id, setupName: e.setup_name, runCount: e.run_count, createdAt: new Date(e.created_at).getTime() })) });
});
route("POST", "/api/admin/exercises", async (req) => {
  requireAdmin(req);
  const b = await readJson(req, 10_000);
  const title = cleanText(b.title, "שם התרגיל", 100);
  const s = await q("select id from setups where id=$1 and image is not null", [b.setupId]);
  if (!s.rows.length) throw new HttpError(400, "בחרו מפה (עם תמונה)");
  for (let i = 0; i < 6; i++) {
    const code = randomCode(6), id = newId("e_");
    try {
      await q("insert into exercises (id,title,code,setup_id) values ($1,$2,$3,$4)", [id, title, code, b.setupId]);
      return json(201, { id, code });
    } catch (e) { if (e.code !== "23505") throw e; }
  }
  throw new HttpError(500, "לא הצלחתי ליצור קוד ייחודי");
});
route("PATCH", "/api/admin/exercises/:id", async (req, ctx) => {
  requireAdmin(req);
  const b = await readJson(req, 10_000);
  if (b.status !== undefined) {
    if (b.status !== "open" && b.status !== "closed") throw new HttpError(400, "סטטוס לא תקין");
    await q("update exercises set status=$2 where id=$1", [ctx.params.id, b.status]);
  }
  if (b.title !== undefined) await q("update exercises set title=$2 where id=$1", [ctx.params.id, cleanText(b.title, "שם התרגיל", 100)]);
  return json(200, { ok: true });
});
route("DELETE", "/api/admin/exercises/:id", async (req, ctx) => {
  requireAdmin(req);
  await q("delete from exercises where id=$1", [ctx.params.id]);
  return json(200, { ok: true });
});

/* ---- admin: history */
function runFilters(url) {
  const where = [], params = [];
  const ex = url.searchParams.get("exercise"), text = url.searchParams.get("q");
  if (ex) { params.push(ex); where.push(`r.exercise_id = $${params.length}`); }
  if (text) { params.push("%" + text.replace(/[%_\\]/g, "\\$&") + "%"); where.push(`(r.trainee_name ilike $${params.length} or r.team ilike $${params.length})`); }
  return { clause: where.length ? " where " + where.join(" and ") : "", params };
}
route("GET", "/api/admin/runs", async (req, ctx) => {
  requireAdmin(req);
  const f = runFilters(ctx.url);
  const r = await q(`${RUN_SELECT}${f.clause} order by r.created_at desc limit 3000`, f.params);
  return json(200, { runs: r.rows.map(runSummary) });
});
route("GET", "/api/admin/runs.csv", async (req, ctx) => {
  requireAdmin(req);
  const f = runFilters(ctx.url);
  const r = await q(`${RUN_SELECT}${f.clause} order by r.created_at asc limit 5000`, f.params);
  const csv = runsToCsv(r.rows.map((x) => ({ id: x.id, ts: new Date(x.created_at).getTime(), exerciseCode: x.exercise_code, name: x.trainee_name, team: x.team,
    setupName: x.setup_name, unit: x.unit, seq: x.seq, blocks: x.blocks })));
  return new Response(csv, { status: 200, headers: { "content-type": "text/csv; charset=utf-8", "content-disposition": 'attachment; filename="dakira-history.csv"', ...NO_STORE } });
});
route("POST", "/api/admin/runs/import", async (req) => {
  requireAdmin(req);
  const text = (await readBytes(req, 3_000_000)).toString("utf8");
  const parsed = csvToRuns(text);
  const skipped = parsed.errors.slice();
  let added = 0, existing = 0;
  const exCache = new Map();
  for (const run of parsed.runs) {
    if (!exCache.has(run.exerciseCode)) {
      const e = await q("select e.id, s.points, s.m_per_px, s.north_offset, s.radius from exercises e join setups s on s.id=e.setup_id where e.code=$1", [run.exerciseCode]);
      exCache.set(run.exerciseCode, e.rows[0] || null);
    }
    const e = exCache.get(run.exerciseCode);
    if (!e) { skipped.push(run.id + ": קוד תרגיל לא קיים (" + (run.exerciseCode || "ריק") + ")"); continue; }
    const bad = validateRoute(run.seq, run.blocks, run.unit);
    if (bad) { skipped.push(run.id + ": " + bad); continue; }
    let score;
    try { score = scoreRun(e, run.seq, run.blocks, run.unit); } catch (err) { skipped.push(run.id + ": " + err.message); continue; }
    (await insertRun(run.id, e.id, run.name.slice(0, 60), (run.team || "").slice(0, 60), run.unit, run.seq, run.blocks, score, run.ts)) ? added++ : existing++;
  }
  return json(200, { added, existing, skipped });
});
route("DELETE", "/api/admin/runs/:id", async (req, ctx) => {
  requireAdmin(req);
  await q("delete from runs where id=$1", [ctx.params.id]);
  return json(200, { ok: true });
});

/* ------------------------------------------------------------------ entry */
export default async (req, context) => {
  try {
    const url = new URL(req.url);
    csrfCheck(req, url);
    const path = url.pathname.replace(/\/+$/, "") || "/";
    let methodMismatch = false;
    for (const r of routes) {
      const m = r.re.exec(path);
      if (!m) continue;
      if (r.method !== req.method) { methodMismatch = true; continue; }
      return await r.handler(req, { params: m.groups || {}, url, context });
    }
    throw new HttpError(methodMismatch ? 405 : 404, methodMismatch ? "שיטה לא נתמכת" : "לא נמצא");
  } catch (e) {
    if (e instanceof HttpError) return json(e.status, { error: e.message, ...(e.extra || {}) });
    console.error("api error", e);
    return json(500, { error: "שגיאת שרת" });
  }
};
