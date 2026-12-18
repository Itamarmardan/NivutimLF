import { test } from "node:test";
import assert from "node:assert/strict";
import { computeRun, summarize, parseCoord, makeGeo, coordToPx, pxToCoord, bearingDeg, buildLegs, runsToCsv, csvToRuns, validateRoute } from "../public/js/core.mjs";

const near = (a, b, msg) => assert.ok(Math.abs(a - b) < 1e-6, `${msg}: got ${a}, want ${b}`);
const setup = { mPerPx: 1, northOffset: 0, radius: 20, points: [{ n: "1", x: 100, y: 500 }, { n: "2", x: 100, y: 300 }, { n: "3", x: 300, y: 300 }] };

test("an exact route hits every point and closes the loop", () => {
  const res = computeRun(setup, ["1", "2", "3", "1"], [{ legs: [{ az: 0, d: 200 }] }, { legs: [{ az: 1600, d: 200 }] }, { legs: [{ az: 4800, d: 200 }, { az: 3200, d: 200 }] }], "mil");
  assert.ok(res.every((b) => b.errReset < 1e-6 && b.hit));
  const s = summarize(res, ["1", "2", "3", "1"], "reset"); assert.equal(s.returned, true); assert.equal(s.closureOk, true);
});
test("mils and degrees agree", () => {
  const a = computeRun(setup, ["1", "2"], [{ legs: [{ az: 1600, d: 100 }] }], "mil"), b = computeRun(setup, ["1", "2"], [{ legs: [{ az: 90, d: 100 }] }], "deg");
  near(a[0].pinReset.x, b[0].pinReset.x, "x"); near(a[0].pinReset.y, b[0].pinReset.y, "y");
});
test("a clockwise error lands to the right of the line", () => {
  const r = computeRun(setup, ["1", "2"], [{ legs: [{ az: 100, d: 200 }] }], "mil")[0];
  assert.ok(r.offReset.cross > 0); assert.ok(Math.abs(r.errReset - 19.6) < 0.1);
});
test("cumulative mode keeps drift, reset mode does not", () => {
  const r = computeRun(setup, ["1", "2", "3"], [{ legs: [{ az: 100, d: 200 }] }, { legs: [{ az: 1600, d: 200 }] }], "mil");
  assert.ok(r[1].errReset < 1e-6); assert.ok(r[1].errCum > 15);
});
test("coordinates: parse, georeference with rotation, round trip", () => {
  assert.deepEqual(parseCoord("123456"), { e: 12300, n: 45600 });
  assert.deepEqual(parseCoord("214500 635000"), { e: 214500, n: 635000 });
  assert.equal(parseCoord("12"), null);
  const off = 30, mpp = 2.5, o = { x: 100, y: 700 };
  const g2p = (e, n) => { const d = Math.hypot(e, n), a = Math.atan2(e, n) + off * Math.PI / 180; return { x: o.x + d / mpp * Math.sin(a), y: o.y - d / mpp * Math.cos(a) }; };
  const p2 = g2p(2000, 3000), ref = [{ ...o, e: 214000, n: 635000 }, { x: p2.x, y: p2.y, e: 216000, n: 638000 }], geo = makeGeo(ref);
  near(geo.mpp, mpp, "mpp"); near(geo.off, off, "off");
  const px = coordToPx(ref, geo, { e: 215000, n: 636000 }), want = g2p(1000, 1000); near(px.x, o.x + (want.x - o.x), "x"); near(px.y, want.y, "y");
  const back = pxToCoord(ref, geo, px); near(back.e, 215000, "e"); near(back.n, 636000, "n");
  near(bearingDeg(o, coordToPx(ref, geo, { e: 214000, n: 636000 }), geo.off), 0, "north");
});
test("route builder closes a loop", () => {
  const r = buildLegs([{ label: "A", x: 0, y: 0 }, { label: "B", x: 0, y: -400 }, { label: "C", x: 400, y: -400 }], 1, 0, true);
  assert.equal(r.legs.length, 3); near(r.legs[0].mil, 0, "A>B"); near(r.legs[1].mil, 1600, "B>C"); near(r.total, 400 + 400 + Math.hypot(400, 400), "total");
});
test("csv round trip keeps hebrew, quotes and commas", () => {
  const runs = [{ id: "r_a", ts: 1700000000000, exerciseCode: "AB12CD", name: 'דני "הנווט"', team: "צוות, 18", setupName: "מפה א", unit: "mil", seq: ["1", "2", "3"], blocks: [{ legs: [{ az: 100.5, d: 300 }, { az: 200, d: 50 }] }, { legs: [{ az: 1600, d: 400 }] }] }];
  const back = csvToRuns(runsToCsv(runs)); assert.deepEqual(back.errors, []); assert.deepEqual(back.runs, runs.map(({ setupName, ...r }) => ({ ...r, setupName })));
  assert.equal(csvToRuns("a,b\n1,2").errors.length, 1);
});
test("validateRoute rejects bad input", () => {
  const ok = [{ legs: [{ az: 10, d: 5 }] }];
  assert.equal(validateRoute(["1", "2"], ok, "mil"), null);
  for (const [s, b, u] of [[["1"], ok, "mil"], [["1", "2"], [], "mil"], [["1", "2"], ok, "x"], [["1", "2"], [{ legs: [{ az: 7000, d: 5 }] }], "mil"], [["1", "2"], [{ legs: [{ az: 1, d: -5 }] }], "mil"], [["1", "2"], [{ legs: [{ az: "1", d: 5 }] }], "mil"]])
    assert.notEqual(validateRoute(s, b, u), null);
});
