// Shared UI helpers: DOM builder, API client, pan/zoom map canvas, and the result view.
import { computeRun, summarize, bearingDeg } from "./core.mjs";

export function el(tag, props, ...kids) {
  const e = document.createElement(tag);
  if (props) for (const k in props) {
    const v = props[k];
    if (k === "class") e.className = v;
    else if (k === "text") e.textContent = v;
    else if (k === "value") e.value = v;
    else if (k.startsWith("on")) e.addEventListener(k.slice(2), v);
    else if (v === true) e.setAttribute(k, "");
    else if (v !== false && v != null) e.setAttribute(k, v);
  }
  for (const group of kids) for (const c of [].concat(group)) {
    if (c == null || c === false) continue;
    e.append(c.nodeType ? c : document.createTextNode(String(c)));
  }
  return e;
}
export const clear = (n) => { n.textContent = ""; return n; };
export const m = (x) => (x == null ? "-" : Math.round(x) + " מ'");
export const fmtDate = (ts) => { try { return new Date(ts).toLocaleString("he-IL", { dateStyle: "short", timeStyle: "short" }); } catch { return ""; } };
export const today = () => new Date().toISOString().slice(0, 10);

/* ------------------------------------------------------------------ API */
export async function api(path, { method = "GET", body, raw, headers } = {}) {
  const opts = { method, credentials: "same-origin", headers: { "x-requested-with": "dakira", ...(headers || {}) } };
  if (body !== undefined) { opts.headers["content-type"] = "application/json"; opts.body = JSON.stringify(body); }
  if (raw) { opts.body = raw.data; opts.headers["content-type"] = raw.type; }
  let r;
  try { r = await fetch("/api" + path, opts); } catch { const e = new Error("אין חיבור לשרת"); e.status = 0; throw e; }
  const ct = r.headers.get("content-type") || "";
  const data = ct.includes("json") ? await r.json() : await r.text();
  if (!r.ok) { const e = new Error((data && data.error) || "שגיאה " + r.status); e.status = r.status; e.data = data; throw e; }
  return data;
}
export function downloadText(filename, text, mime = "text/csv;charset=utf-8") {
  const url = URL.createObjectURL(new Blob([text], { type: mime }));
  const a = el("a", { href: url, download: filename }); document.body.append(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 2000);
}

/* ------------------------------------------------------------------ canvas drawing */
export function label(ctx, text, p, color, dx, dy) {
  ctx.font = "bold 13px system-ui,Arial"; ctx.lineWidth = 3; ctx.strokeStyle = "rgba(255,255,255,.95)";
  ctx.textAlign = "left"; ctx.textBaseline = "middle";
  const x = p.x + (dx == null ? 8 : dx), y = p.y + (dy == null ? -8 : dy);
  ctx.strokeText(text, x, y); ctx.fillStyle = color; ctx.fillText(text, x, y);
}
export function dot(ctx, p, r, fill, stroke) {
  ctx.beginPath(); ctx.arc(p.x, p.y, r, 0, 6.2832); ctx.fillStyle = fill; ctx.fill();
  if (stroke) { ctx.lineWidth = 2; ctx.strokeStyle = stroke; ctx.stroke(); }
}
export function cross(ctx, p, r, color) {
  ctx.lineWidth = 3; ctx.strokeStyle = color; ctx.beginPath();
  ctx.moveTo(p.x - r, p.y - r); ctx.lineTo(p.x + r, p.y + r); ctx.moveTo(p.x + r, p.y - r); ctx.lineTo(p.x - r, p.y + r); ctx.stroke();
}
export function loadImg(url, cb) { const im = new Image(); im.onload = () => cb(im); im.onerror = () => cb(null); im.src = url; }

/* Pan (drag), zoom (wheel, pinch, buttons) and tap on an image. */
export function MapView(canvas) {
  const ctx = canvas.getContext("2d"); const ptrs = {};
  let img = null, k = 1, tx = 0, ty = 0, W = 0, H = 0, dpr = 1, minK = 0.05, layers = null, onTap = null, fitted = false, moved = 0;
  const toS = (x, y) => ({ x: x * k + tx, y: y * k + ty });
  function draw() {
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0); ctx.fillStyle = "#e9e9e9"; ctx.fillRect(0, 0, W, H);
    if (img) ctx.drawImage(img, tx, ty, img.naturalWidth * k, img.naturalHeight * k);
    if (layers) layers(ctx, toS, k);
  }
  function fit() {
    if (!img || !W) return;
    k = Math.min(W / img.naturalWidth, H / img.naturalHeight); minK = k * 0.6;
    tx = (W - img.naturalWidth * k) / 2; ty = (H - img.naturalHeight * k) / 2; fitted = true; draw();
  }
  function size() {
    const r = canvas.getBoundingClientRect(); if (!r.width) return;
    dpr = window.devicePixelRatio || 1; W = r.width; H = r.height;
    canvas.width = Math.round(W * dpr); canvas.height = Math.round(H * dpr);
    if (img && !fitted) fit(); else draw();
  }
  function zoomAt(cx, cy, f) { const nk = Math.max(minK, Math.min(14, k * f)); f = nk / k; tx = cx - (cx - tx) * f; ty = cy - (cy - ty) * f; k = nk; draw(); }
  const pos = (e) => { const r = canvas.getBoundingClientRect(); return { x: e.clientX - r.left, y: e.clientY - r.top }; };
  const dist = (a, b) => Math.hypot(a.x - b.x, a.y - b.y), mid = (a, b) => ({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 });
  canvas.addEventListener("pointerdown", (e) => { try { canvas.setPointerCapture(e.pointerId); } catch {} ptrs[e.pointerId] = pos(e); moved = 0; });
  canvas.addEventListener("pointermove", (e) => {
    if (!ptrs[e.pointerId]) return;
    const p = pos(e), keys = Object.keys(ptrs);
    if (keys.length === 1) { const o = ptrs[e.pointerId]; tx += p.x - o.x; ty += p.y - o.y; moved += Math.abs(p.x - o.x) + Math.abs(p.y - o.y); ptrs[e.pointerId] = p; draw(); }
    else {
      let a = ptrs[keys[0]], b = ptrs[keys[1]]; const before = dist(a, b), m0 = mid(a, b);
      ptrs[e.pointerId] = p; a = ptrs[keys[0]]; b = ptrs[keys[1]];
      const after = dist(a, b), m1 = mid(a, b); tx += m1.x - m0.x; ty += m1.y - m0.y; moved += 10;
      if (before > 0) zoomAt(m1.x, m1.y, after / before); else draw();
    }
  });
  const up = (e) => {
    if (!ptrs[e.pointerId]) return;
    const single = Object.keys(ptrs).length === 1; delete ptrs[e.pointerId];
    if (single && moved < 6 && onTap && e.type === "pointerup") { const p = pos(e); onTap((p.x - tx) / k, (p.y - ty) / k); }
  };
  canvas.addEventListener("pointerup", up); canvas.addEventListener("pointercancel", up);
  canvas.addEventListener("wheel", (e) => { e.preventDefault(); const p = pos(e); zoomAt(p.x, p.y, e.deltaY < 0 ? 1.15 : 1 / 1.15); }, { passive: false });
  if (window.ResizeObserver) new ResizeObserver(size).observe(canvas); else window.addEventListener("resize", size);
  return { setImage(i) { img = i; fitted = false; size(); }, setLayers(f) { layers = f; draw(); }, setOnTap(f) { onTap = f; }, zoom(f) { zoomAt(W / 2, H / 2, f); }, fit, draw };
}
export function mapBar(mv) {
  return el("div", { class: "mapbar" },
    el("button", { class: "small", type: "button", text: "+", "aria-label": "הגדל", onclick: () => mv.zoom(1.4) }),
    el("button", { class: "small", type: "button", text: "-", "aria-label": "הקטן", onclick: () => mv.zoom(1 / 1.4) }),
    el("button", { class: "small", type: "button", text: "התאם למסך", onclick: () => mv.fit() }));
}

/* ------------------------------------------------------------------ result view */
const ptOf = (setup, n) => setup.points.find((q) => q.n === n);
function straightAz(setup, b, unit) {
  const dg = bearingDeg(ptOf(setup, b.from), ptOf(setup, b.to), setup.northOffset || 0);
  return unit === "mil" ? String(Math.round(dg * 6400 / 360)) : dg.toFixed(1);
}
export function resultBlock(setup, run) {
  let mode = "reset"; const mpp = setup.mPerPx, radius = setup.radius || 50;
  const res = computeRun(setup, run.seq, run.blocks, run.unit);
  const cards = el("div", { class: "cards" }), tbl = el("div", { class: "tblwrap" });
  const canvas = el("canvas", { class: "map", "aria-label": "המסלול על המפה" }), mv = MapView(canvas);
  const b1 = el("button", { type: "button", class: "on", text: "איפוס בכל נקודה", onclick: () => setMode("reset") });
  const b2 = el("button", { type: "button", text: "שגיאה מצטברת", onclick: () => setMode("cum") });
  function setMode(x) { mode = x; b1.classList.toggle("on", x === "reset"); b2.classList.toggle("on", x === "cum"); paint(); }
  const stat = (cls, big, small) => el("div", { class: "stat " + cls }, el("b", { text: big }), el("span", { text: small }));
  function paint() {
    const sm = summarize(res, run.seq, mode), h = mode === "cum" ? "hitCum" : "hit", ek = mode === "cum" ? "errCum" : "errReset";
    clear(cards).append(
      stat(sm.hits === sm.n ? "ok" : "", sm.hits + " מתוך " + sm.n, "נקודות שנדקרו (רדיוס " + radius + " מ')"),
      stat("", m(sm.mean), "סטייה ממוצעת"), stat("", m(sm.max), "סטייה מקסימלית"),
      sm.returned ? stat(sm.closureOk ? "ok" : "bad", sm.closureOk ? "חזרו" : "לא חזרו", "חזרה לנקודת ההתחלה, סטייה " + m(sm.closure))
        : stat("", "-", "לא הוגדרה חזרה לנקודת ההתחלה"));
    const tb = el("table", null, el("thead", null, el("tr", null,
      ["קטע", "מרחק אמיתי", "מרחק שהוזן", "אזימוט ישר (" + (run.unit === "mil" ? "מיל" : "מעלות") + ")", "סטייה", "אורך או קוצר", "ימין או שמאל", "תוצאה"].map((t) => el("th", { text: t })))));
    const body = el("tbody");
    for (const b of res) {
      const o = mode === "cum" ? b.offCum : b.offReset;
      const along = o.along == null ? "-" : (o.along >= 0 ? "ארוך " : "קצר ") + m(Math.abs(o.along));
      const cr = o.cross == null ? "-" : (o.cross >= 0 ? "ימינה " : "שמאלה ") + m(Math.abs(o.cross));
      body.append(el("tr", null, el("td", { text: b.from + " > " + b.to }), el("td", { text: m(b.trueDist) }), el("td", { text: m(b.total) }),
        el("td", { text: straightAz(setup, b, run.unit) }), el("td", { text: m(b[ek]) }), el("td", { text: along }), el("td", { text: cr }),
        el("td", null, el("span", { class: "tag " + (b[h] ? "ok" : "bad"), text: b[h] ? "נדקרה" : "הוחמצה" }))));
    }
    tb.append(body); clear(tbl).append(tb);
    mv.setLayers((ctx, toS, k) => {
      const inSeq = new Set(run.seq);
      for (const p of setup.points) if (!inSeq.has(p.n)) { const s = toS(p.x, p.y); dot(ctx, s, 4, "rgba(110,110,110,.85)"); label(ctx, p.n, s, "#555"); }
      for (const b of res) {
        const path = (mode === "cum" ? b.pathCum : b.pathReset).map((q) => toS(q.x, q.y));
        ctx.lineWidth = 2.5; ctx.strokeStyle = "#e8590c"; ctx.beginPath();
        path.forEach((q, j) => (j ? ctx.lineTo(q.x, q.y) : ctx.moveTo(q.x, q.y))); ctx.stroke();
        const pin = path[path.length - 1], ts = toS(ptOf(setup, b.to).x, ptOf(setup, b.to).y);
        ctx.setLineDash([5, 4]); ctx.lineWidth = 1.5; ctx.strokeStyle = "#555"; ctx.beginPath(); ctx.moveTo(pin.x, pin.y); ctx.lineTo(ts.x, ts.y); ctx.stroke();
        ctx.beginPath(); ctx.arc(ts.x, ts.y, radius / mpp * k, 0, 6.2832); ctx.lineWidth = 1.5; ctx.strokeStyle = "rgba(29,95,209,.8)"; ctx.setLineDash([4, 3]); ctx.stroke(); ctx.setLineDash([]);
        if (b[h]) dot(ctx, pin, 6, "#2b8a3e", "#fff"); else cross(ctx, pin, 7, "#c92a2a");
      }
      run.seq.forEach((n, i) => { const p = ptOf(setup, n), s = toS(p.x, p.y); dot(ctx, s, 5, i === 0 ? "#1d5fd1" : "#fff", "#1d5fd1"); label(ctx, n + (i === 0 ? " (התחלה)" : ""), s, "#1d5fd1"); });
    });
  }
  const wrap = el("div", null, cards, el("div", { class: "row" }, b1, b2),
    el("div", { class: "hint", text: "איפוס בכל נקודה: כל קטע מתחיל מהנקודה האמיתית. שגיאה מצטברת: הסטייה נצברת לאורך כל הציר. עיגול כחול הוא רדיוס הדקירה, X אדום הוא דקירה שהוחמצה." }),
    mapBar(mv), canvas, tbl);
  loadImg("/api/image/" + encodeURIComponent(setup.id), (im) => {
    if (!im) { canvas.replaceWith(el("div", { class: "err", text: "לא ניתן לטעון את תמונת המפה" })); return; }
    mv.setImage(im);
  });
  paint();
  return wrap;
}
