/* Pure navigation math. No DOM here, so it can be tested in node. */
var DEG = Math.PI / 180;

export function toDeg(v, unit) { return unit === "mil" ? v * 360 / 6400 : v; }

export function parseNum(s) {
  var n = parseFloat(String(s == null ? "" : s).trim().replace(",", "."));
  return isFinite(n) ? n : NaN;
}

export function parseSeq(text) {
  return String(text || "").split(/[\s,;]+/).map(function (t) { return t.trim(); }).filter(Boolean);
}

/* How far a pin is from the target, split into along the leg line and across it. */
export function offsets(from, to, pin, mpp) {
  var ux = to.x - from.x, uy = to.y - from.y, len = Math.hypot(ux, uy);
  if (!len) return { along: null, cross: null };
  ux /= len; uy /= len;
  var ex = pin.x - to.x, ey = pin.y - to.y;
  return { along: (ex * ux + ey * uy) * mpp, cross: (ex * -uy + ey * ux) * mpp };
}

/*
 setup: {points:[{n,x,y}], mPerPx, northOffset, radius}
 seq: point numbers in order, blocks[i].legs = [{az,d}] going from seq[i] to seq[i+1]
 Two views: "reset" restarts every block from the true point, "cum" keeps the drift.
*/
export function computeRun(setup, seq, blocks, unit) {
  var pts = {};
  setup.points.forEach(function (p) { pts[String(p.n)] = p; });
  var mpp = setup.mPerPx, off = setup.northOffset || 0, radius = setup.radius || 50;
  var cum = { x: pts[seq[0]].x, y: pts[seq[0]].y };
  var out = [];
  blocks.forEach(function (b, i) {
    var from = pts[seq[i]], to = pts[seq[i + 1]];
    var r = { x: from.x, y: from.y }, c = { x: cum.x, y: cum.y };
    var rp = [{ x: r.x, y: r.y }], cp = [{ x: c.x, y: c.y }], total = 0;
    b.legs.forEach(function (l) {
      var a = (toDeg(l.az, unit) + off) * DEG, px = l.d / mpp;
      var dx = px * Math.sin(a), dy = -px * Math.cos(a);
      r = { x: r.x + dx, y: r.y + dy }; c = { x: c.x + dx, y: c.y + dy };
      rp.push(r); cp.push(c); total += l.d;
    });
    var errR = Math.hypot(r.x - to.x, r.y - to.y) * mpp;
    var errC = Math.hypot(c.x - to.x, c.y - to.y) * mpp;
    out.push({
      from: seq[i], to: seq[i + 1],
      trueDist: Math.hypot(to.x - from.x, to.y - from.y) * mpp, total: total,
      errReset: errR, errCum: errC, hit: errR <= radius, hitCum: errC <= radius,
      pathReset: rp, pathCum: cp, pinReset: r, pinCum: c,
      offReset: offsets(from, to, r, mpp), offCum: offsets(from, to, c, mpp)
    });
    cum = c;
  });
  return out;
}

export function summarize(res, seq, mode) {
  var k = mode === "cum" ? "errCum" : "errReset", h = mode === "cum" ? "hitCum" : "hit";
  var n = res.length, hits = res.filter(function (b) { return b[h]; }).length;
  var mean = res.reduce(function (s, b) { return s + b[k]; }, 0) / n;
  var max = Math.max.apply(null, res.map(function (b) { return b[k]; }));
  var returned = seq.length > 2 && seq[seq.length - 1] === seq[0];
  return {
    n: n, hits: hits, mean: mean, max: max, returned: returned,
    closure: returned ? res[n - 1][k] : null, closureOk: returned ? res[n - 1][h] : null
  };
}

/* ---- coordinates and route building ---- */
export function digitsToM(s) {
  if (!/^\d+(\.\d+)?$/.test(s)) return NaN;
  if (s.indexOf(".") >= 0 || s.length >= 6) return parseFloat(s);
  return parseFloat(s) * Math.pow(10, 5 - s.length);   /* 3 digits = 100 m units, 4 = 10 m, 5 = 1 m */
}
/* "123456", "12345 67890", "214500 635000" -> {e, n} in meters, or null */
export function parseCoord(text) {
  var t = String(text || "").trim().replace(/[()]/g, "");
  var parts = t.split(/[\s,;\/]+/).filter(Boolean), e, n;
  if (parts.length === 1 && /^\d+$/.test(parts[0]) && parts[0].length >= 6 && parts[0].length % 2 === 0) {
    var h = parts[0].length / 2; e = digitsToM(parts[0].slice(0, h)); n = digitsToM(parts[0].slice(h));
  } else if (parts.length === 2) { e = digitsToM(parts[0]); n = digitsToM(parts[1]); }
  else return null;
  return isFinite(e) && isFinite(n) ? { e: e, n: n } : null;
}
/* ref: two map pixels with known coordinates [{x,y,e,n},{x,y,e,n}] -> scale and north offset */
export function makeGeo(ref) {
  var a = ref[0], b = ref[1];
  var pd = Math.hypot(b.x - a.x, b.y - a.y), gd = Math.hypot(b.e - a.e, b.n - a.n);
  if (!pd || !gd) return null;
  var off = Math.atan2(b.x - a.x, -(b.y - a.y)) / DEG - Math.atan2(b.e - a.e, b.n - a.n) / DEG;
  off = ((off + 180) % 360 + 360) % 360 - 180;
  return { mpp: gd / pd, off: off };
}
export function coordToPx(ref, geo, c) {
  var dE = c.e - ref[0].e, dN = c.n - ref[0].n, gd = Math.hypot(dE, dN);
  if (!gd) return { x: ref[0].x, y: ref[0].y };
  var a = Math.atan2(dE, dN) + geo.off * DEG, r = gd / geo.mpp;
  return { x: ref[0].x + r * Math.sin(a), y: ref[0].y - r * Math.cos(a) };
}
export function pxToCoord(ref, geo, p) {
  var dx = p.x - ref[0].x, dy = p.y - ref[0].y, r = Math.hypot(dx, dy) * geo.mpp;
  var a = Math.atan2(dx, -dy) - geo.off * DEG;
  return { e: ref[0].e + r * Math.sin(a), n: ref[0].n + r * Math.cos(a) };
}
/* map bearing from a to b in degrees, 0-360, relative to true north (off = map rotation) */
export function bearingDeg(a, b, off) {
  var d = Math.atan2(b.x - a.x, -(b.y - a.y)) / DEG - (off || 0);
  return ((d % 360) + 360) % 360;
}
/* pts: [{label,x,y}]. loop closes the circuit back to the first point. */
export function buildLegs(pts, mpp, off, loop) {
  var seq = pts.slice(); if (loop && pts.length > 1) seq.push(pts[0]);
  var legs = [], total = 0;
  for (var i = 0; i < seq.length - 1; i++) {
    var deg = bearingDeg(seq[i], seq[i + 1], off), d = Math.hypot(seq[i + 1].x - seq[i].x, seq[i + 1].y - seq[i].y) * mpp;
    total += d; legs.push({ from: seq[i].label, to: seq[i + 1].label, deg: deg, mil: deg * 6400 / 360, dist: d, a: seq[i], b: seq[i + 1] });
  }
  return { legs: legs, total: total };
}

/* ---- CSV: one row per leg, so a run survives a round trip through Excel ---- */
export var CSV_HEAD = ["run_id", "timestamp_ms", "exercise_code", "name", "team", "setup_name", "unit", "seq", "block", "leg", "azimuth", "distance_m"];
export function csvCell(v) { return '"' + String(v == null ? "" : v).replace(/"/g, '""') + '"'; }
export function runsToCsv(runs) {
  var rows = [CSV_HEAD];
  runs.forEach(function (r) {
    r.blocks.forEach(function (b, bi) {
      b.legs.forEach(function (l, li) {
        rows.push([r.id, r.ts, r.exerciseCode || "", r.name, r.team || "", r.setupName || "", r.unit, r.seq.join(" "), bi + 1, li + 1, l.az, l.d]);
      });
    });
  });
  return "\uFEFF" + rows.map(function (r) { return r.map(csvCell).join(","); }).join("\r\n");
}
export function parseCsv(text) {
  text = String(text).replace(/^\uFEFF/, "");
  var rows = [], row = [], cur = "", q = false;
  for (var i = 0; i < text.length; i++) {
    var ch = text[i];
    if (q) { if (ch === '"') { if (text[i + 1] === '"') { cur += '"'; i++; } else q = false; } else cur += ch; }
    else if (ch === '"') q = true;
    else if (ch === ",") { row.push(cur); cur = ""; }
    else if (ch === "\n" || ch === "\r") {
      if (ch === "\r" && text[i + 1] === "\n") i++;
      row.push(cur); cur = ""; if (row.length > 1 || row[0] !== "") rows.push(row); row = [];
    } else cur += ch;
  }
  if (cur !== "" || row.length) { row.push(cur); rows.push(row); }
  return rows;
}
/* -> {runs:[{id,ts,name,team,setupName,unit,seq,blocks}], errors:[text]} */
export function csvToRuns(text) {
  var rows = parseCsv(text), errors = [], order = [], by = {};
  if (!rows.length) return { runs: [], errors: ["הקובץ ריק"] };
  var idx = {}; rows[0].forEach(function (h, i) { idx[h.trim()] = i; });
  var missing = CSV_HEAD.filter(function (h) { return !(h in idx); });
  if (missing.length) return { runs: [], errors: ["חסרות עמודות: " + missing.join(", ")] };
  rows.slice(1).forEach(function (r, ri) {
    var g = function (h) { return (r[idx[h]] || "").trim(); }, id = g("run_id");
    if (!id) { errors.push("שורה " + (ri + 2) + " בלי run_id"); return; }
    if (!by[id]) { by[id] = { id: id, ts: parseInt(g("timestamp_ms"), 10) || Date.now(), exerciseCode: g("exercise_code").toUpperCase(), name: g("name"), team: g("team"), setupName: g("setup_name"),
      unit: g("unit"), seq: parseSeq(g("seq")), rows: [] }; order.push(id); }
    by[id].rows.push({ block: parseInt(g("block"), 10), az: parseNum(g("azimuth")), d: parseNum(g("distance_m")) });
  });
  var runs = [];
  order.forEach(function (id) {
    var x = by[id], bad = null, blocks = [];
    if (x.unit !== "mil" && x.unit !== "deg") bad = "יחידה לא תקינה";
    else if (!x.name) bad = "חסר שם";
    else x.rows.forEach(function (l) {
      if (!(l.block >= 1) || !isFinite(l.az) || !(l.d > 0) || l.az < 0 || l.az > (x.unit === "mil" ? 6400 : 360)) { bad = "ערך לא תקין"; return; }
      (blocks[l.block - 1] = blocks[l.block - 1] || { legs: [] }).legs.push({ az: l.az, d: l.d });
    });
    if (!bad) { for (var i = 0; i < blocks.length; i++) if (!blocks[i]) bad = "קטעים חסרים"; }
    if (!bad && x.seq.length !== blocks.length + 1) bad = "מספר הקטעים לא תואם לרצף הנקודות";
    if (bad) errors.push(id + ": " + bad); else runs.push({ id: id, ts: x.ts, exerciseCode: x.exerciseCode, name: x.name, team: x.team, setupName: x.setupName, unit: x.unit, seq: x.seq, blocks: blocks });
  });
  return { runs: runs, errors: errors };
}


/* Shared by server and client: structural checks only; point numbers are checked against the map on the server. */
export function validateRoute(seq, blocks, unit) {
  if (unit !== "mil" && unit !== "deg") return "יחידה לא תקינה";
  if (!Array.isArray(seq) || seq.length < 2 || seq.length > 41) return "רצף הנקודות לא תקין";
  if (!seq.every(function (s) { return typeof s === "string" && /^\S{1,12}$/.test(s); })) return "מספר נקודה לא תקין";
  if (!Array.isArray(blocks) || blocks.length !== seq.length - 1) return "מספר הקטעים לא תואם לרצף הנקודות";
  var max = unit === "mil" ? 6400 : 360;
  for (var i = 0; i < blocks.length; i++) {
    var legs = blocks[i] && blocks[i].legs;
    if (!Array.isArray(legs) || legs.length < 1 || legs.length > 40) return "מספר השורות בקטע לא תקין";
    for (var j = 0; j < legs.length; j++) {
      var az = legs[j].az, d = legs[j].d;
      if (typeof az !== "number" || !isFinite(az) || az < 0 || az > max) return "אזימוט לא תקין";
      if (typeof d !== "number" || !isFinite(d) || d <= 0 || d > 100000) return "מרחק לא תקין";
    }
  }
  return null;
}
