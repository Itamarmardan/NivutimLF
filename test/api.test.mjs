import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import pg from "pg";

process.env.DATABASE_URL ??= "postgres://postgres@127.0.0.1:54329/dakira";
process.env.SESSION_SECRET = "x".repeat(40);
process.env.ADMIN_PASSWORD = "correct horse battery";
process.env.DEV_INSECURE_COOKIES = "1";
const { start } = await import("../dev-server.mjs");

let server, base, admin = "", setupId, exId, code, trainee = "";
const H = { "x-requested-with": "dakira", "content-type": "application/json" };
async function call(method, path, { body, cookie, raw, headers } = {}) {
  const r = await fetch(base + path, { method, headers: { ...(raw ? { "x-requested-with": "dakira" } : H), ...(cookie ? { cookie } : {}), ...(headers || {}) }, body: raw ?? (body ? JSON.stringify(body) : undefined) });
  const ct = r.headers.get("content-type") || "";
  return { status: r.status, data: ct.includes("json") ? await r.json() : Buffer.from(await r.arrayBuffer()), cookies: r.headers.getSetCookie(), headers: r.headers };
}
const cookieOf = (r) => r.cookies.map((c) => c.split(";")[0]).join("; ");

before(async () => {
  const c = new pg.Client({ connectionString: process.env.DATABASE_URL }); await c.connect();
  await c.query("drop schema public cascade; create schema public;"); await c.end();
  server = await start(0); base = "http://127.0.0.1:" + server.address().port;
});
after(() => server.close());

// 1x1 jpeg
const JPEG = Buffer.from("/9j/4AAQSkZJRgABAQEASABIAAD/2wBDAP//////////////////////////////////////////////////////////////////////////////////////wgALCAABAAEBAREA/8QAFBABAAAAAAAAAAAAAAAAAAAAAP/aAAgBAQABPxA=", "base64");

test("csrf and auth are enforced", async () => {
  const noHeader = await fetch(base + "/api/admin/login", { method: "POST", body: "{}" });
  assert.equal(noHeader.status, 403);
  assert.equal((await call("GET", "/api/admin/setups")).status, 401);
  assert.equal((await call("GET", "/api/me")).status, 401);
  assert.equal((await call("POST", "/api/runs", { body: {} })).status, 401);
});

test("admin login: wrong password, then right password", async () => {
  assert.equal((await call("POST", "/api/admin/login", { body: { password: "nope" } })).status, 401);
  const ok = await call("POST", "/api/admin/login", { body: { password: process.env.ADMIN_PASSWORD } });
  assert.equal(ok.status, 200);
  assert.match(ok.cookies[0], /HttpOnly/); assert.match(ok.cookies[0], /SameSite=Strict/);
  admin = cookieOf(ok);
  assert.equal((await call("GET", "/api/admin/me", { cookie: admin })).status, 200);
});

test("admin login locks out after 5 failures", async () => {
  for (let i = 0; i < 4; i++) await call("POST", "/api/admin/login", { body: { password: "bad" + i } });
  const r = await call("POST", "/api/admin/login", { body: { password: "right?" + Date.now() } });
  assert.ok([401, 429].includes(r.status));
  const locked = await call("POST", "/api/admin/login", { body: { password: process.env.ADMIN_PASSWORD } });
  assert.equal(locked.status, 429, "even the right password is refused while locked");
  const c = new pg.Client({ connectionString: process.env.DATABASE_URL }); await c.connect(); await c.query("delete from attempts"); await c.end();
});

test("create a map, upload its image, reject bad input", async () => {
  const points = [{ n: "1", x: 200, y: 600 }, { n: "2", x: 200, y: 300 }, { n: "3", x: 600, y: 300 }];
  assert.equal((await call("POST", "/api/admin/setups", { cookie: admin, body: { name: "x", w: 1000, h: 800, mPerPx: 1, radius: 30, points: [points[0]] } })).status, 400);
  assert.equal((await call("POST", "/api/admin/setups", { cookie: admin, body: { name: "x", w: 1000, h: 800, mPerPx: 1, radius: 30, points: [points[0], points[0]] } })).status, 400);
  const r = await call("POST", "/api/admin/setups", { cookie: admin, body: { name: "ניווט בדיקה", w: 1000, h: 800, mPerPx: 1, northOffset: 0, radius: 30, points } });
  assert.equal(r.status, 201); setupId = r.data.id;
  assert.equal((await call("PUT", `/api/admin/setups/${setupId}/image`, { cookie: admin, raw: Buffer.from("not an image at all"), headers: { "content-type": "image/jpeg" } })).status, 400);
  assert.equal((await call("PUT", `/api/admin/setups/${setupId}/image`, { cookie: admin, raw: JPEG, headers: { "content-type": "image/jpeg" } })).status, 200);
});

test("create an exercise; trainee joins with code and name", async () => {
  assert.equal((await call("POST", "/api/admin/exercises", { cookie: admin, body: { title: "t", setupId: "nope" } })).status, 400);
  const r = await call("POST", "/api/admin/exercises", { cookie: admin, body: { title: "תרגיל 1", setupId } });
  assert.equal(r.status, 201); exId = r.data.id; code = r.data.code; assert.match(code, /^[A-Z2-9]{6}$/);
  assert.equal((await call("POST", "/api/join", { body: { code: "ZZZZZZ", name: "דני" } })).status, 404);
  const j = await call("POST", "/api/join", { body: { code: code.toLowerCase(), name: "דני", team: "צוות 18" } });
  assert.equal(j.status, 200); trainee = cookieOf(j);
  assert.match(j.cookies[0], /HttpOnly/);
  assert.equal((await call("GET", "/api/me", { cookie: trainee })).data.name, "דני");
});

test("trainee cannot see the map or points before submitting", async () => {
  const img = await call("GET", `/api/image/${setupId}`, { cookie: trainee });
  assert.equal(img.status, 403);
  const me = await call("GET", "/api/me", { cookie: trainee });
  assert.equal(JSON.stringify(me.data).includes('"points"'), false);
});

test("submitting a route validates and scores it on the server", async () => {
  const route = (az1) => ({ unit: "mil", seq: ["1", "2", "3", "1"], blocks: [{ legs: [{ az: az1, d: 300 }] }, { legs: [{ az: 1600, d: 400 }] }, { legs: [{ az: 4800, d: 400 }, { az: 3200, d: 300 }] }] });
  assert.equal((await call("POST", "/api/runs", { cookie: trainee, body: { ...route(0), unit: "grad" } })).status, 400);
  assert.equal((await call("POST", "/api/runs", { cookie: trainee, body: { ...route(7000) } })).status, 400);
  const unk = await call("POST", "/api/runs", { cookie: trainee, body: { unit: "mil", seq: ["1", "99"], blocks: [{ legs: [{ az: 0, d: 10 }] }] } });
  assert.equal(unk.status, 422); assert.deepEqual(unk.data.unknown, ["99"]);
  const r = await call("POST", "/api/runs", { cookie: trainee, body: route(60) });
  assert.equal(r.status, 201);
  assert.equal(r.data.run.hits, 3); assert.equal(r.data.run.returned, true); assert.equal(r.data.run.closureOk, true);
  assert.ok(Math.abs(r.data.run.meanErr - 5.89) < 0.1, "mean error " + r.data.run.meanErr);
  assert.equal(r.data.setup.points.length, 3);
  const bad = await call("POST", "/api/runs", { cookie: trainee, body: route(2000) });
  assert.equal(bad.data.run.hits, 2, "a 2000 mil error misses the first point");
});

test("after submitting, the trainee can see the map and only their own runs", async () => {
  assert.equal((await call("GET", `/api/image/${setupId}`, { cookie: trainee })).status, 200);
  const mine = await call("GET", "/api/runs/mine", { cookie: trainee });
  assert.equal(mine.data.runs.length, 2);
  const other = await call("POST", "/api/join", { body: { code, name: "רן", team: "" } });
  assert.equal(other.status, 200, "an empty team is allowed");
  const otherCookie = cookieOf(other);
  assert.equal((await call("GET", `/api/runs/${mine.data.runs[0].id}`, { cookie: otherCookie })).status, 404);
  assert.equal((await call("GET", `/api/image/${setupId}`, { cookie: otherCookie })).status, 403);
  assert.equal((await call("GET", `/api/runs/${mine.data.runs[0].id}`, { cookie: trainee })).status, 200);
});

test("a tampered or forged cookie is rejected", async () => {
  const [body, sig] = trainee.split("=")[1].split(".");
  const forged = JSON.parse(Buffer.from(body, "base64url")); forged.name = "מנהל";
  const fake = "dakira_trainee=" + Buffer.from(JSON.stringify(forged)).toString("base64url") + "." + sig;
  assert.equal((await call("GET", "/api/me", { cookie: fake })).status, 401);
  const asAdmin = "dakira_admin=" + trainee.split("=")[1];
  assert.equal((await call("GET", "/api/admin/me", { cookie: asAdmin })).status, 401);
  assert.equal((await call("GET", "/api/admin/setups", { cookie: trainee })).status, 401);
});

test("admin dashboard, csv export and import round trip", async () => {
  const list = await call("GET", `/api/admin/runs?exercise=${exId}`, { cookie: admin });
  assert.equal(list.data.runs.length, 2);
  assert.equal((await call("GET", "/api/admin/runs?q=" + encodeURIComponent("צוות 18"), { cookie: admin })).data.runs.length, 2);
  assert.equal((await call("GET", "/api/admin/runs?q=%25", { cookie: admin })).data.runs.length, 0, "wildcards are escaped");
  const csv = await call("GET", `/api/admin/runs.csv?exercise=${exId}`, { cookie: admin });
  assert.equal(csv.status, 200); const text = csv.data.toString("utf8");
  assert.ok(text.startsWith("\uFEFF"));
  const again = await call("POST", "/api/admin/runs/import", { cookie: admin, raw: text, headers: { "content-type": "text/csv" } });
  assert.deepEqual([again.data.added, again.data.existing, again.data.skipped.length], [0, 2, 0]);
  const renamed = text.replaceAll("r_", "r_imp").replaceAll(code, "NOPE22");
  const skip = await call("POST", "/api/admin/runs/import", { cookie: admin, raw: renamed, headers: { "content-type": "text/csv" } });
  assert.equal(skip.data.added, 0); assert.ok(skip.data.skipped.length >= 1);
  const fresh = await call("POST", "/api/admin/runs/import", { cookie: admin, raw: text.replaceAll("r_", "r_imp"), headers: { "content-type": "text/csv" } });
  assert.equal(fresh.data.added, 2);
  assert.equal((await call("GET", `/api/admin/runs?exercise=${exId}`, { cookie: admin })).data.runs.length, 4);
});

test("closing an exercise blocks new routes and new joins", async () => {
  assert.equal((await call("PATCH", `/api/admin/exercises/${exId}`, { cookie: admin, body: { status: "closed" } })).status, 200);
  const r = await call("POST", "/api/runs", { cookie: trainee, body: { unit: "mil", seq: ["1", "2"], blocks: [{ legs: [{ az: 0, d: 10 }] }] } });
  assert.equal(r.status, 403);
  assert.equal((await call("POST", "/api/join", { body: { code, name: "חדש" } })).status, 404);
});

test("deleting: map in use is protected, exercise cascades", async () => {
  assert.equal((await call("DELETE", `/api/admin/setups/${setupId}`, { cookie: admin })).status, 409);
  assert.equal((await call("DELETE", `/api/admin/exercises/${exId}`, { cookie: admin })).status, 200);
  assert.equal((await call("GET", "/api/admin/runs", { cookie: admin })).data.runs.length, 0);
  assert.equal((await call("DELETE", `/api/admin/setups/${setupId}`, { cookie: admin })).status, 200);
});

test("logout clears cookies", async () => {
  const r = await call("POST", "/api/logout", {});
  assert.equal(r.cookies.length, 2); assert.ok(r.cookies.every((c) => /Max-Age=0/.test(c)));
});
