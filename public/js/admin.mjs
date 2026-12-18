// Instructor app: exercises, maps, route builder, and the history dashboard.
import { el, clear, m, fmtDate, today, api, downloadText, MapView, mapBar, loadImg, label, dot, cross, resultBlock } from "./ui.mjs";
import { parseNum, parseCoord, makeGeo, coordToPx, buildLegs } from "./core.mjs";

const app = document.getElementById("app"), tabsEl = document.getElementById("tabs");
let tab = "exercises", timer = null;
const dash = { exercise: "", q: "", open: "", msg: "", ok: true };

function stopTimer() { if (timer) { clearInterval(timer); timer = null; } }
function renderTabs() {
  clear(tabsEl);
  for (const [id, t] of [["exercises", "תרגילים"], ["maps", "מפות"], ["builder", "בניית ציר"], ["dash", "דשבורד"]])
    tabsEl.append(el("button", { class: "tab" + (tab === id ? " on" : ""), type: "button", text: t, onclick: () => { tab = id; renderTabs(); renderTab(); } }));
  tabsEl.append(el("button", { class: "tab small", type: "button", text: "יציאה", onclick: async () => { try { await api("/admin/logout", { method: "POST", body: {} }); } catch {} stopTimer(); viewLogin(); } }));
}
function renderTab() {
  stopTimer(); clear(app);
  ({ exercises: viewExercises, maps: viewMaps, builder: viewBuilder, dash: viewDash })[tab]();
}

/* ------------------------------------------------------------------ login */
function viewLogin(msg) {
  clear(app); clear(tabsEl);
  const err = el("div", { class: "err", role: "alert", text: msg || "" });
  const pw = el("input", { type: "password", autocomplete: "current-password", class: "ltr" });
  const go = async () => {
    err.textContent = "";
    try { await api("/admin/login", { method: "POST", body: { password: pw.value } }); pw.value = ""; renderTabs(); renderTab(); }
    catch (e) { err.textContent = e.message; pw.value = ""; }
  };
  pw.addEventListener("keydown", (e) => { if (e.key === "Enter") go(); });
  app.append(el("div", { class: "card login" }, el("h2", { text: "כניסת מדריך" }), el("label", { text: "סיסמה" }), pw, err,
    el("button", { class: "primary", type: "button", text: "כניסה", onclick: go })));
}
async function guard(fn) {   // run an API call; if the session ended, go back to login
  try { return await fn(); } catch (e) { if (e.status === 401) { viewLogin("הכניסה פגה, היכנסו שוב"); return null; } throw e; }
}
const errBox = () => el("div", { class: "err", role: "alert" });
const twoStep = (btn, label2, action) => { let armed = false; btn.addEventListener("click", () => { if (!armed) { armed = true; btn.textContent = label2; setTimeout(() => { armed = false; }, 4000); return; } action(); }); return btn; };

/* ------------------------------------------------------------------ exercises */
async function viewExercises() {
  const err = errBox(), list = el("div");
  const sel = el("select"), title = el("input", { type: "text", placeholder: "למשל: ניווט חוליות 18", maxlength: "100" });
  const card = el("div", { class: "card" }, el("h2", { text: "תרגיל חדש" }), el("label", { text: "שם" }), title, el("label", { text: "מפה" }), sel, err,
    el("button", { class: "primary", type: "button", text: "צור תרגיל וקוד כניסה", onclick: async () => {
      err.textContent = "";
      try { await guard(() => api("/admin/exercises", { method: "POST", body: { title: title.value, setupId: sel.value } })); title.value = ""; load(); } catch (e) { err.textContent = e.message; }
    } }));
  app.append(card, el("div", { class: "card" }, el("h2", { text: "תרגילים" }), list));
  async function load() {
    const [s, e] = await Promise.all([guard(() => api("/admin/setups")), guard(() => api("/admin/exercises"))]);
    if (!s || !e) return;
    clear(sel); sel.append(el("option", { value: "", text: s.setups.some((x) => x.hasImage) ? "בחר מפה" : "אין מפות. הוסיפו בלשונית מפות" }));
    for (const x of s.setups) if (x.hasImage) sel.append(el("option", { value: x.id, text: x.name }));
    clear(list);
    if (!e.exercises.length) list.append(el("div", { class: "hint", text: "אין תרגילים עדיין." }));
    for (const x of e.exercises) {
      const toggle = el("button", { class: "small", type: "button", text: x.status === "open" ? "סגור תרגיל" : "פתח מחדש", onclick: async () => { await guard(() => api("/admin/exercises/" + x.id, { method: "PATCH", body: { status: x.status === "open" ? "closed" : "open" } })); load(); } });
      const del = twoStep(el("button", { class: "small danger", type: "button", text: "מחק" }), "לחצו שוב למחיקה (כולל כל הצירים)", async () => { await guard(() => api("/admin/exercises/" + x.id, { method: "DELETE" })); load(); });
      const copy = el("button", { class: "small", type: "button", text: "העתק הוראות", onclick: async () => {
        try { await navigator.clipboard.writeText("כניסה לתרגיל: " + location.origin + "/\nקוד: " + x.code); copy.textContent = "הועתק"; } catch { copy.textContent = location.origin + "/ קוד " + x.code; } } });
      list.append(el("div", { class: "card exrow" },
        el("div", null, el("b", { text: x.title }), el("div", { class: "hint", text: x.setupName + " | " + x.runCount + " צירים | " + (x.status === "open" ? "פתוח" : "סגור") + " | " + fmtDate(x.createdAt) })),
        el("div", null, el("div", { class: "code", text: x.code }), el("div", { class: "row", style: "margin-top:6px" }, toggle, copy, del))));
    }
  }
  load();
}

/* ------------------------------------------------------------------ maps */
async function viewMaps() {
  const list = el("div"), editor = el("div");
  app.append(el("div", { class: "card" }, el("h2", { text: "מפות קיימות" }), list), editor);
  async function load() {
    const r = await guard(() => api("/admin/setups")); if (!r) return; clear(list);
    if (!r.setups.length) list.append(el("div", { class: "hint", text: "אין מפות עדיין. הוסיפו מפה למטה." }));
    for (const s of r.setups) {
      const del = twoStep(el("button", { class: "small danger", type: "button", text: "מחק" }), "לחצו שוב לאישור", async () => {
        try { await guard(() => api("/admin/setups/" + s.id, { method: "DELETE" })); load(); } catch (e) { del.textContent = e.message; } });
      list.append(el("div", { class: "row", style: "margin-bottom:6px" }, el("b", { class: "grow", text: s.name }),
        el("span", { class: "hint", text: s.pointCount + " נקודות, רדיוס " + s.radius + " מ'" + (s.hasGeo ? ", מכויל נ.צ." : "") }), del));
    }
  }
  load(); mapEditor(editor, load);
}

function mapEditor(box, onSaved) {
  const E = { img: null, blob: null, w: 0, h: 0, points: [], calib: [], mPerPx: 0, geo: null, mode: "calib", method: "dist" };
  const err = errBox(), info = el("div", { class: "hint" });
  const name = el("input", { type: "text", placeholder: "למשל: ניווט רמת הגולן", maxlength: "100" });
  const radius = el("input", { class: "ltr", inputmode: "numeric", value: "50" }), north = el("input", { class: "ltr", inputmode: "decimal", value: "0" });
  const file = el("input", { type: "file", accept: "image/*" });
  const canvas = el("canvas", { class: "map" }), mv = MapView(canvas);
  const dist = el("input", { class: "ltr", inputmode: "decimal", placeholder: "מרחק אמיתי במטרים" });
  const c1 = el("input", { class: "ltr", placeholder: "נ.צ. של סימון 1" }), c2 = el("input", { class: "ltr", placeholder: "נ.צ. של סימון 2" });
  const num = el("input", { class: "ltr", placeholder: "מספר נקודה" }), coordIn = el("input", { class: "ltr", placeholder: "נ.צ. (אפשר במקום לחיצה על המפה)" });
  const chips = el("div", { class: "chips" });
  const calBtn = el("button", { type: "button", class: "on", text: "1. כיול", onclick: () => setMode("calib") });
  const addBtn = el("button", { type: "button", text: "2. הוספת נקודות", onclick: () => setMode("add") });
  const mDist = el("button", { type: "button", class: "on small", text: "לפי מרחק ידוע", onclick: () => setMethod("dist") });
  const mGeo = el("button", { type: "button", class: "small", text: "לפי נ.צ. (מאפשר הזנת נקודות בקואורדינטות)", onclick: () => setMethod("geo") });
  const setMode = (x) => { E.mode = x; calBtn.classList.toggle("on", x === "calib"); addBtn.classList.toggle("on", x === "add"); calBox.style.display = x === "calib" ? "" : "none"; addBox.style.display = x === "add" ? "" : "none"; };
  const setMethod = (x) => { E.method = x; mDist.classList.toggle("on", x === "dist"); mGeo.classList.toggle("on", x === "geo"); distBox.style.display = x === "dist" ? "" : "none"; geoBox.style.display = x === "geo" ? "" : "none"; };
  const distBox = el("div", null, el("div", { class: "hint", text: "לחצו על שתי נקודות במפה שהמרחק ביניהן ידוע (למשל שני קווי רשת), והזינו את המרחק." }),
    el("div", { class: "row" }, dist, el("button", { type: "button", text: "קבע קנה מידה", onclick: () => {
      const d = parseNum(dist.value);
      if (E.calib.length < 2) return (err.textContent = "סמנו שתי נקודות במפה");
      if (!(d > 0)) return (err.textContent = "הזינו מרחק במטרים");
      E.geo = null; E.mPerPx = d / Math.hypot(E.calib[0].x - E.calib[1].x, E.calib[0].y - E.calib[1].y);
      err.textContent = ""; info.textContent = "קנה מידה: פיקסל אחד הוא " + E.mPerPx.toFixed(2) + " מטר. כדי להוסיף נקודות לפי נ.צ. כיילו לפי נ.צ."; setMode("add"); mv.draw();
    } })));
  const geoBox = el("div", { style: "display:none" },
    el("div", { class: "hint", text: "לחצו על שני סימונים רחוקים זה מזה במפה (כל אחד עם נ.צ. ידוע), והזינו את הנ.צ. שלהם לפי הסדר שסימנתם. פורמטים: 123456, או 12345 67890, או 214500 635000. קנה המידה והטיית הצפון יחושבו לבד." }),
    c1, c2, el("button", { type: "button", style: "margin-top:8px", text: "כייל לפי נ.צ.", onclick: () => {
      const a = parseCoord(c1.value), b = parseCoord(c2.value);
      if (E.calib.length < 2) return (err.textContent = "סמנו שתי נקודות במפה");
      if (!a || !b) return (err.textContent = "נ.צ. לא תקין");
      const ref = [{ x: E.calib[0].x, y: E.calib[0].y, e: a.e, n: a.n }, { x: E.calib[1].x, y: E.calib[1].y, e: b.e, n: b.n }], g = makeGeo(ref);
      if (!g) return (err.textContent = "שני הסימונים חייבים להיות שונים");
      E.geo = { ref, mpp: g.mpp, off: g.off }; E.mPerPx = g.mpp;
      err.textContent = ""; info.textContent = "כויל לפי נ.צ.: פיקסל אחד הוא " + g.mpp.toFixed(2) + " מטר, הטיית צפון " + g.off.toFixed(1) + " מעלות"; setMode("add"); mv.draw();
    } }));
  const calBox = el("div", null, el("div", { class: "row" }, mDist, mGeo), distBox, geoBox);
  const paintChips = () => { clear(chips); E.points.forEach((p, i) => chips.append(el("span", { class: "chip" }, p.n, el("button", { type: "button", text: "x", "aria-label": "מחק נקודה " + p.n, onclick: () => { E.points.splice(i, 1); paintChips(); mv.draw(); } })))); };
  const addBox = el("div", { style: "display:none" },
    el("div", { class: "hint", text: "כתבו מספר נקודה ולחצו על מקומה במפה, או הזינו נ.צ. ולחצו על הכפתור (דורש כיול לפי נ.צ.)." }), num,
    el("div", { class: "row", style: "margin-top:6px" }, el("div", { class: "grow" }, coordIn), el("button", { type: "button", text: "הוסף לפי נ.צ.", onclick: () => {
      const n = num.value.trim(), c = parseCoord(coordIn.value);
      if (!E.geo) return (err.textContent = "כיילו קודם לפי נ.צ.");
      if (!n || /\s/.test(n)) return (err.textContent = "כתבו מספר נקודה בלי רווחים");
      if (!c) return (err.textContent = "נ.צ. לא תקין");
      if (E.points.some((p) => p.n === n)) return (err.textContent = "המספר " + n + " כבר קיים");
      const px = coordToPx(E.geo.ref, E.geo, c);
      if (px.x < 0 || px.y < 0 || px.x > E.w || px.y > E.h) return (err.textContent = "הנ.צ. מחוץ לגבולות המפה");
      err.textContent = ""; E.points.push({ n, x: Math.round(px.x * 10) / 10, y: Math.round(px.y * 10) / 10 }); num.value = ""; coordIn.value = ""; paintChips(); mv.draw();
    } })), chips);
  mv.setLayers((ctx, toS) => {
    for (const p of E.points) { const s = toS(p.x, p.y); dot(ctx, s, 5, "#1d5fd1", "#fff"); label(ctx, p.n, s, "#1d5fd1"); }
    E.calib.forEach((c, i) => { const s = toS(c.x, c.y); cross(ctx, s, 7, "#e8590c"); label(ctx, "כיול " + (i + 1), s, "#e8590c"); });
  });
  mv.setOnTap((x, y) => {
    if (!E.img) return;
    if (E.mode === "calib") { if (E.calib.length >= 2) E.calib = []; E.calib.push({ x, y }); mv.draw(); return; }
    const n = num.value.trim();
    if (!n) return (err.textContent = "כתבו קודם מספר נקודה");
    if (/\s/.test(n)) return (err.textContent = "מספר נקודה בלי רווחים");
    if (E.points.some((p) => p.n === n)) return (err.textContent = "המספר " + n + " כבר קיים");
    err.textContent = ""; E.points.push({ n, x: Math.round(x), y: Math.round(y) }); num.value = ""; paintChips(); mv.draw();
  });
  file.addEventListener("change", () => {
    const f = file.files && file.files[0]; if (!f) return;
    const url = URL.createObjectURL(f);
    loadImg(url, (im) => {
      URL.revokeObjectURL(url);
      if (!im) return (err.textContent = "לא ניתן לקרוא את התמונה");
      const sc = Math.min(1, 2000 / Math.max(im.naturalWidth, im.naturalHeight));
      const c = document.createElement("canvas"); c.width = Math.round(im.naturalWidth * sc); c.height = Math.round(im.naturalHeight * sc);
      c.getContext("2d").drawImage(im, 0, 0, c.width, c.height);
      c.toBlob((b) => {
        E.blob = b; E.w = c.width; E.h = c.height; E.points = []; E.calib = []; E.mPerPx = 0; E.geo = null; paintChips();
        const u2 = URL.createObjectURL(b);
        loadImg(u2, (im2) => { E.img = im2; mv.setImage(im2); err.textContent = ""; info.textContent = "טענו מפה. כיילו קנה מידה."; setMode("calib"); });
      }, "image/jpeg", 0.85);
    });
  });
  const saveBtn = el("button", { class: "primary", type: "button", text: "שמור מפה", onclick: async () => {
    const r = parseNum(radius.value), nd = parseNum(north.value);
    if (!name.value.trim()) return (err.textContent = "תנו שם למפה");
    if (!E.blob) return (err.textContent = "העלו תמונת מפה");
    if (!E.mPerPx) return (err.textContent = "כיילו קנה מידה");
    if (E.points.length < 2) return (err.textContent = "סמנו לפחות שתי נקודות");
    if (!(r > 0)) return (err.textContent = "רדיוס דקירה לא תקין");
    saveBtn.disabled = true; err.textContent = ""; info.textContent = "שומר...";
    let id = null;
    try {
      const body = { name: name.value, w: E.w, h: E.h, mPerPx: E.mPerPx, northOffset: E.geo ? E.geo.off : (isFinite(nd) ? nd : 0), radius: r, points: E.points };
      if (E.geo) body.geo = { ref: E.geo.ref };
      const created = await guard(() => api("/admin/setups", { method: "POST", body })); if (!created) return; id = created.id;
      await api("/admin/setups/" + id + "/image", { method: "PUT", raw: { data: E.blob, type: "image/jpeg" } });
      clear(box); mapEditor(box, onSaved); onSaved();
    } catch (e) {
      if (id) { try { await api("/admin/setups/" + id, { method: "DELETE" }); } catch {} }
      saveBtn.disabled = false; info.textContent = ""; err.textContent = "שמירה נכשלה: " + e.message;
    }
  } });
  box.append(el("div", { class: "card" }, el("h2", { text: "מפה חדשה" }), el("label", { text: "שם" }), name,
    el("div", { class: "row" }, el("div", { class: "grow" }, el("label", { text: "רדיוס דקירה במטרים" }), radius),
      el("div", { class: "grow" }, el("label", { text: "הטיית צפון במעלות (רק אם כיול לפי מרחק)" }), north)),
    el("label", { text: "תמונת מפה" }), file, info, el("div", { class: "row", style: "margin-top:10px" }, calBtn, addBtn), calBox, addBox, mapBar(mv), canvas, err, saveBtn));
}

/* ------------------------------------------------------------------ route builder */
async function viewBuilder() {
  const err = errBox(), out = el("div");
  const sel = el("select"), ta = el("textarea", { rows: "6", class: "ltr", placeholder: "101\n205\n312\n\nאו נ.צ. בשורה משלה:\n123456\n12345 67890" });
  const loop = el("input", { type: "checkbox", checked: true, id: "loopChk" });
  const s = await guard(() => api("/admin/setups")); if (!s) return;
  sel.append(el("option", { value: "", text: s.setups.length ? "בחר מפה" : "אין מפות עדיין" }));
  for (const x of s.setups) if (x.hasImage) sel.append(el("option", { value: x.id, text: x.name }));
  app.append(el("div", { class: "card" }, el("h2", { text: "בניית ציר" }),
    el("div", { class: "hint", text: "הזינו את הנקודות לפי הסדר: מספרי נקודות מהמפה, או נ.צ. (נתמך כשהמפה כוילה לפי נ.צ.). כל נקודה בשורה משלה, או כמה מספרי נקודות באותה שורה. האפליקציה מחשבת אזימוט ומרחק לכל קטע." }),
    el("label", { text: "מפה" }), sel, el("label", { text: "נקודות לפי הסדר" }), ta,
    el("div", { class: "row", style: "margin-top:8px" }, loop, el("label", { for: "loopChk", style: "margin:0", text: "ציר מעגלי: חזרה מהנקודה האחרונה לראשונה" })),
    err, el("button", { class: "primary", type: "button", text: "בנה ציר", onclick: build })), out);
  async function build() {
    clear(out); err.textContent = "";
    if (!sel.value) return (err.textContent = "בחרו מפה");
    const r = await guard(() => api("/admin/setups/" + sel.value)); if (!r) return;
    const st = r.setup, known = new Map(st.points.map((p) => [p.n, p])), geo = st.geo ? { mpp: st.mPerPx, off: st.northOffset || 0, ref: st.geo.ref } : null;
    const pts = [];
    for (const line of ta.value.split(/[\n;]+/).map((x) => x.trim()).filter(Boolean)) {
      const toks = line.split(/[\s,]+/).filter(Boolean);
      if (toks.every((t) => known.has(t))) { for (const t of toks) pts.push({ label: t, x: known.get(t).x, y: known.get(t).y }); continue; }
      const c = parseCoord(line);
      if (!c) return (err.textContent = "לא הצלחתי להבין את השורה: " + line);
      if (!geo) return (err.textContent = "המפה לא כוילה לפי נ.צ., אז אי אפשר להזין נ.צ. (" + line + ")");
      const px = coordToPx(geo.ref, geo, c);
      if (px.x < 0 || px.y < 0 || px.x > st.w || px.y > st.h) return (err.textContent = "הנ.צ. מחוץ לגבולות המפה: " + line);
      pts.push({ label: line.replace(/\s+/g, "-"), x: px.x, y: px.y });
    }
    if (pts.length < 2) return (err.textContent = "צריך לפחות שתי נקודות");
    const res = buildLegs(pts, st.mPerPx, st.northOffset || 0, loop.checked);
    const body = el("tbody"), txt = [];
    res.legs.forEach((l, i) => {
      body.append(el("tr", null, el("td", { text: i + 1 }), el("td", { text: l.from + " > " + l.to }), el("td", { text: Math.round(l.mil) }), el("td", { text: l.deg.toFixed(1) }), el("td", { text: Math.round(l.dist) + " מ'" })));
      txt.push((i + 1) + ". " + l.from + " > " + l.to + ": אזימוט " + Math.round(l.mil) + " מיל (" + l.deg.toFixed(1) + " מעלות), מרחק " + Math.round(l.dist) + " מ'");
    });
    txt.push("סה\"כ: " + Math.round(res.total) + " מ'");
    const canvas = el("canvas", { class: "map" }), mv = MapView(canvas), copyMsg = el("span", { class: "okmsg" });
    mv.setLayers((ctx, toS) => {
      res.legs.forEach((l, i) => {
        const a = toS(l.a.x, l.a.y), b = toS(l.b.x, l.b.y);
        ctx.lineWidth = 2.5; ctx.strokeStyle = "#e8590c"; ctx.beginPath(); ctx.moveTo(a.x, a.y); ctx.lineTo(b.x, b.y); ctx.stroke();
        const mx = (a.x + b.x) / 2, my = (a.y + b.y) / 2, ang = Math.atan2(b.y - a.y, b.x - a.x);
        ctx.fillStyle = "#e8590c"; ctx.beginPath(); ctx.moveTo(mx + 9 * Math.cos(ang), my + 9 * Math.sin(ang));
        ctx.lineTo(mx + 9 * Math.cos(ang + 2.4), my + 9 * Math.sin(ang + 2.4)); ctx.lineTo(mx + 9 * Math.cos(ang - 2.4), my + 9 * Math.sin(ang - 2.4)); ctx.fill();
        label(ctx, String(i + 1), { x: mx, y: my }, "#e8590c", 10, -10);
      });
      pts.forEach((p, i) => { const s2 = toS(p.x, p.y); dot(ctx, s2, 5, i === 0 ? "#1d5fd1" : "#fff", "#1d5fd1"); label(ctx, p.label + (i === 0 ? " (התחלה)" : ""), s2, "#1d5fd1"); });
    });
    loadImg("/api/image/" + encodeURIComponent(st.id), (im) => { if (im) mv.setImage(im); });
    out.append(el("div", { class: "card" }, el("h3", { text: (loop.checked ? "ציר מעגלי, " : "ציר, ") + res.legs.length + " קטעים" }),
      el("div", { class: "tblwrap" }, el("table", null, el("thead", null, el("tr", null, ["#", "קטע", "אזימוט (מיל)", "אזימוט (מעלות)", "מרחק"].map((t) => el("th", { text: t })))), body)),
      el("div", { class: "row" }, el("button", { type: "button", text: "העתק כטקסט", onclick: async () => { try { await navigator.clipboard.writeText(txt.join("\n")); copyMsg.textContent = "הועתק"; } catch { copyMsg.textContent = ""; } } }), copyMsg),
      mapBar(mv), canvas));
  }
}

/* ------------------------------------------------------------------ dashboard */
function spark(vals) {
  const NS = "http://www.w3.org/2000/svg", svg = document.createElementNS(NS, "svg");
  svg.setAttribute("class", "spark"); svg.setAttribute("viewBox", "0 0 90 24");
  if (vals.length < 2) return svg;
  const mx = Math.max(...vals) || 1, pts = vals.map((v, i) => (i * 88 / (vals.length - 1) + 1).toFixed(1) + "," + (22 - v / mx * 20).toFixed(1));
  const pl = document.createElementNS(NS, "polyline"); pl.setAttribute("points", pts.join(" ")); pl.setAttribute("fill", "none"); pl.setAttribute("stroke", "currentColor"); pl.setAttribute("stroke-width", "2");
  svg.appendChild(pl); return svg;
}
function filterQuery() {
  const p = new URLSearchParams(); if (dash.exercise) p.set("exercise", dash.exercise); if (dash.q) p.set("q", dash.q);
  const s = p.toString(); return s ? "?" + s : "";
}
async function viewDash() {
  const body = el("div"), msg = el("span", { class: dash.ok ? "okmsg" : "err", text: dash.msg });
  const setMsg = (t, ok) => { dash.msg = t; dash.ok = ok; msg.className = ok ? "okmsg" : "err"; msg.textContent = t; };
  const exSel = el("select", { onchange: () => { dash.exercise = exSel.value; dash.open = ""; load(); } }, el("option", { value: "", text: "כל התרגילים" }));
  const q = el("input", { type: "text", placeholder: "חיפוש לפי שם או צוות", value: dash.q });
  let qt; q.addEventListener("input", () => { clearTimeout(qt); qt = setTimeout(() => { dash.q = q.value; load(); }, 300); });
  const fin = el("input", { type: "file", accept: ".csv,text/csv", style: "display:none", onchange: async () => {
    const f = fin.files && fin.files[0]; fin.value = ""; if (!f) return;
    setMsg("מייבא...", true);
    try {
      const r = await guard(() => api("/admin/runs/import", { method: "POST", raw: { data: f, type: "text/csv" } })); if (!r) return;
      setMsg("יובאו " + r.added + " צירים" + (r.existing ? ", " + r.existing + " כבר קיימים" : "") + (r.skipped.length ? ", " + r.skipped.length + " דולגו (" + r.skipped.slice(0, 2).join("; ") + ")" : ""), r.skipped.length === 0); load();
    } catch (e) { setMsg("הייבוא נכשל: " + e.message, false); }
  } });
  app.append(el("div", { class: "card" }, el("div", { class: "row" }, el("h2", { class: "grow", text: "היסטוריית צירים" }), el("button", { class: "small", type: "button", text: "רענן", onclick: () => load() })),
    el("div", { class: "row" }, el("div", { class: "grow" }, exSel), el("div", { class: "grow" }, q)),
    el("div", { class: "row", style: "margin-top:8px" },
      el("button", { type: "button", text: "ייצא CSV", onclick: async () => {
        try { const r = await fetch("/api/admin/runs.csv" + filterQuery(), { credentials: "same-origin", headers: { "x-requested-with": "dakira" } });
          if (!r.ok) throw new Error("שגיאה " + r.status); downloadText("dakira-history-" + today() + ".csv", await r.text()); setMsg("הקובץ הורד", true); } catch (e) { setMsg("הייצוא נכשל: " + e.message, false); } } }),
      el("button", { type: "button", text: "ייבא CSV", onclick: () => fin.click() }), fin, msg), body));
  const ex = await guard(() => api("/admin/exercises")); if (!ex) return;
  for (const x of ex.exercises) exSel.append(el("option", { value: x.id, text: x.title + " (" + x.code + ")" }));
  exSel.value = dash.exercise;
  async function load() {
    const r = await guard(() => api("/admin/runs" + filterQuery())).catch((e) => { clear(body).append(el("div", { class: "err", text: e.message })); return null; });
    if (!r) return;
    const runs = r.runs; clear(body);
    if (!runs.length) { body.append(el("div", { class: "hint", text: "אין צירים להצגה" })); return; }
    const by = new Map();
    for (const run of [...runs].reverse()) { const key = run.name.trim().toLowerCase() + "|" + (run.team || ""); if (!by.has(key)) by.set(key, { name: run.name, team: run.team, list: [] }); by.get(key).list.push(run); }
    const b1 = el("tbody");
    for (const g of by.values()) {
      const mean = g.list.reduce((s, x) => s + x.meanErr, 0) / g.list.length, hits = g.list.reduce((s, x) => s + x.hits, 0), tot = g.list.reduce((s, x) => s + x.n, 0);
      b1.append(el("tr", null, el("td", { text: g.name }), el("td", { text: g.team || "-" }), el("td", { text: g.list.length }), el("td", { text: m(mean) }), el("td", { text: Math.round(hits / tot * 100) + "%" }), el("td", null, spark(g.list.map((x) => x.meanErr)))));
    }
    body.append(el("h3", { text: "סיכום לפי חייל" }), el("div", { class: "tblwrap" }, el("table", null, el("thead", null, el("tr", null, ["שם", "צוות", "צירים", "סטייה ממוצעת", "אחוז דקירות", "מגמה (סטייה)"].map((t) => el("th", { text: t })))), b1)));
    const b2 = el("tbody");
    for (const run of runs) b2.append(el("tr", { class: "click", onclick: () => { dash.open = dash.open === run.id ? "" : run.id; load(); } },
      el("td", { text: fmtDate(run.ts) }), el("td", { text: run.name }), el("td", { text: run.team || "-" }), el("td", { text: run.exerciseTitle }), el("td", { text: run.hits + "/" + run.n }), el("td", { text: m(run.meanErr) }),
      el("td", null, run.returned ? el("span", { class: "tag " + (run.closureOk ? "ok" : "bad"), text: run.closureOk ? "חזר" : "לא חזר" }) : "-")));
    body.append(el("h3", { text: "כל הצירים (לחצו על שורה לצפייה במפה)" }), el("div", { class: "tblwrap" }, el("table", null, el("thead", null, el("tr", null, ["תאריך", "שם", "צוות", "תרגיל", "נקודות", "סטייה ממוצעת", "חזרה"].map((t) => el("th", { text: t })))), b2)));
    const open = runs.find((x) => x.id === dash.open);
    if (open) {
      const det = el("div", { class: "card" }, el("div", { class: "hint", text: "טוען..." })); body.append(det);
      try {
        const p = await guard(() => api("/runs/" + encodeURIComponent(open.id))); if (!p) return;
        const del = twoStep(el("button", { class: "small danger", type: "button", text: "מחק ציר" }), "לחצו שוב למחיקה", async () => { await guard(() => api("/admin/runs/" + open.id, { method: "DELETE" })); dash.open = ""; load(); });
        clear(det).append(el("div", { class: "row" }, el("h3", { class: "grow", text: open.name + ", " + fmtDate(open.ts) }), del), resultBlock(p.setup, p.run));
      } catch (e) { clear(det).append(el("div", { class: "err", text: e.message })); }
    }
  }
  await load();
  timer = setInterval(() => { if (!document.hidden && !dash.open) load(); }, 20000);
}

/* ------------------------------------------------------------------ boot */
(async () => {
  try { await api("/admin/me"); renderTabs(); renderTab(); } catch (e) { viewLogin(e.status === 401 ? "" : e.message); }
})();
