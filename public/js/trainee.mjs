// Trainee app: join with an exercise code, enter a route as azimuth and distance legs, see the result on the map.
import { el, clear, api, resultBlock, downloadText, today, fmtDate, m } from "./ui.mjs";
import { parseNum, parseSeq, validateRoute, runsToCsv } from "./core.mjs";

const app = document.getElementById("app"), nav = document.getElementById("tabs");
let me = null;                                   // {exercise, name, team, runs}
let draft = { unit: "mil", seqText: "", blocks: [] };
try { const d = JSON.parse(sessionStorage.getItem("dakira.draft") || "null"); if (d && d.blocks) draft = d; } catch {}
const saveDraft = () => { try { sessionStorage.setItem("dakira.draft", JSON.stringify(draft)); } catch {} };

function topbar() {
  clear(nav);
  if (me) nav.append(el("span", { class: "muted", text: me.name + (me.team ? " | " + me.team : "") }),
    el("button", { class: "small", type: "button", text: "יציאה", onclick: async () => { try { await api("/logout", { method: "POST", body: {} }); } catch {} me = null; boot(); } }));
}

/* ---- join */
function viewJoin(msg) {
  clear(app); topbar();
  const err = el("div", { class: "err", role: "alert", text: msg || "" });
  const code = el("input", { type: "text", class: "ltr", autocomplete: "off", autocapitalize: "characters", placeholder: "קוד תרגיל", maxlength: "12" });
  const name = el("input", { type: "text", autocomplete: "name", maxlength: "60" }), team = el("input", { type: "text", maxlength: "60" });
  const go = async () => {
    err.textContent = "";
    try { await api("/join", { method: "POST", body: { code: code.value, name: name.value, team: team.value } }); await boot(); }
    catch (e) { err.textContent = e.message; }
  };
  app.append(el("div", { class: "card login" }, el("h2", { text: "כניסה לתרגיל" }),
    el("label", { text: "קוד התרגיל" }), code, el("label", { text: "שם" }), name, el("label", { text: "צוות (לא חובה)" }), team, err,
    el("button", { class: "primary", type: "button", text: "כניסה", onclick: go }),
    el("p", { class: "muted" }, el("a", { href: "/admin", text: "כניסת מדריך" }))));
  for (const i of [code, name, team]) i.addEventListener("keydown", (e) => { if (e.key === "Enter") go(); });
}

/* ---- home: my routes */
function viewHome() {
  clear(app); topbar();
  app.append(el("div", { class: "card" }, el("h2", { text: me.exercise.title }),
    me.exercise.status !== "open" ? el("div", { class: "err", text: "התרגיל נסגר. אפשר לצפות בצירים קודמים בלבד." }) : null,
    el("button", { class: "primary", type: "button", text: "ציר חדש", disabled: me.exercise.status !== "open", onclick: viewForm })));
  const card = el("div", { class: "card" }, el("h3", { text: "הצירים שלי" }));
  if (!me.runs.length) card.append(el("div", { class: "hint", text: "עוד לא שלחת ציר." }));
  else {
    const body = el("tbody");
    for (const r of me.runs) body.append(el("tr", { class: "click", onclick: () => openRun(r.id) },
      el("td", { text: fmtDate(r.ts) }), el("td", { text: r.hits + "/" + r.n }), el("td", { text: m(r.meanErr) }),
      el("td", null, r.returned ? el("span", { class: "tag " + (r.closureOk ? "ok" : "bad"), text: r.closureOk ? "חזר" : "לא חזר" }) : "-")));
    card.append(el("div", { class: "tblwrap" }, el("table", null, el("thead", null, el("tr", null, ["זמן", "נקודות", "סטייה ממוצעת", "חזרה"].map((t) => el("th", { text: t })))), body)));
  }
  app.append(card);
}
async function openRun(id) {
  try { viewResult(await api("/runs/" + encodeURIComponent(id))); } catch (e) { alert(e.message); }
}

/* ---- new route: sequence */
function viewForm() {
  clear(app); topbar();
  const err = el("div", { class: "err", role: "alert" });
  const seq = el("input", { type: "text", class: "ltr", placeholder: "101 205 312 101", value: draft.seqText, oninput: () => { draft.seqText = seq.value; saveDraft(); } });
  const unitBtn = (v, t) => { const b = el("button", { type: "button", class: draft.unit === v ? "on" : "", text: t, onclick: () => { draft.unit = v; saveDraft(); [...b.parentNode.children].forEach((c) => c.classList.remove("on")); b.classList.add("on"); } }); return b; };
  app.append(el("div", { class: "card" }, el("h2", { text: "ציר חדש" }),
    el("label", { text: "יחידת אזימוט" }), el("div", { class: "row" }, unitBtn("mil", "מיליראד (0-6400)"), unitBtn("deg", "מעלות (0-360)")),
    el("label", { text: "מספרי הנקודות שלכם לפי הסדר" }), seq,
    el("div", { class: "hint", text: "הנקודה הראשונה היא נקודת ההתחלה. כדי לדווח חזרה, סיימו באותה נקודה של ההתחלה. הפרידו ברווח או בפסיק." }), err,
    el("div", { class: "row" }, el("button", { type: "button", text: "חזרה", onclick: viewHome }),
      el("button", { class: "primary", type: "button", text: "המשך להזנת הציר", onclick: () => {
        const s = parseSeq(draft.seqText);
        if (s.length < 2) return (err.textContent = "צריך לפחות נקודת התחלה ונקודה אחת");
        if (s.length > 41) return (err.textContent = "יותר מדי נקודות");
        draft.blocks = s.slice(1).map((_, i) => draft.blocks[i] || { legs: [{ az: "", d: "" }] }); saveDraft(); viewRoute();
      } }))));
}

/* ---- new route: legs */
function viewRoute(serverMsg) {
  clear(app); topbar();
  const seq = parseSeq(draft.seqText), unit = draft.unit, maxAz = unit === "mil" ? 6400 : 360;
  const err = el("div", { class: "err", role: "alert", text: serverMsg || "" });
  app.append(el("div", { class: "card" }, el("h2", { text: "הזנת הציר" }),
    el("div", { class: "hint", text: "לכל קטע בין שתי נקודות הזינו את הרצף של אזימוטים ומרחקים (במטרים). יחידה: " + (unit === "mil" ? "מיליראד" : "מעלות") })));
  draft.blocks.forEach((b, bi) => {
    const rows = el("div");
    const paint = () => {
      clear(rows);
      b.legs.forEach((l, li) => rows.append(el("div", { class: "leg" },
        el("input", { class: "ltr", inputmode: "decimal", placeholder: "אזימוט", value: l.az, "aria-label": "אזימוט", oninput: (e) => { l.az = e.target.value; saveDraft(); } }),
        el("input", { class: "ltr", inputmode: "decimal", placeholder: "מרחק במטרים", value: l.d, "aria-label": "מרחק", oninput: (e) => { l.d = e.target.value; saveDraft(); } }),
        el("button", { class: "small danger", type: "button", text: "מחק", "aria-label": "מחק קטע", onclick: () => { if (b.legs.length > 1) { b.legs.splice(li, 1); saveDraft(); paint(); } } }))));
    };
    paint();
    app.append(el("div", { class: "card" }, el("h3", { text: "מנקודה " + seq[bi] + " לנקודה " + seq[bi + 1] }), rows,
      el("button", { class: "small", type: "button", text: "הוסף קטע", onclick: () => { if (b.legs.length < 40) { b.legs.push({ az: "", d: "" }); saveDraft(); paint(); } } })));
  });
  const send = el("button", { class: "primary", type: "button", text: "שלח וקבל משוב", onclick: async () => {
    const blocks = [];
    for (let i = 0; i < draft.blocks.length; i++) {
      const legs = [];
      for (let j = 0; j < draft.blocks[i].legs.length; j++) {
        const l = draft.blocks[i].legs[j], az = parseNum(l.az), d = parseNum(l.d), where = "קטע " + seq[i] + " לנקודה " + seq[i + 1] + ", שורה " + (j + 1);
        if (!isFinite(az) || az < 0 || az > maxAz) return (err.textContent = "אזימוט לא תקין ב" + where + " (0 עד " + maxAz + ")");
        if (!isFinite(d) || d <= 0) return (err.textContent = "מרחק לא תקין ב" + where);
        legs.push({ az, d });
      }
      blocks.push({ legs });
    }
    const bad = validateRoute(seq, blocks, unit); if (bad) return (err.textContent = bad);
    err.textContent = ""; send.disabled = true;
    try {
      const payload = await api("/runs", { method: "POST", body: { seq, blocks, unit } });
      draft = { unit, seqText: "", blocks: [] }; saveDraft();
      me.runs = (await api("/runs/mine")).runs;
      viewResult(payload);
    } catch (e) { send.disabled = false; if (e.status === 401) { me = null; return viewJoin("הכניסה פגה, היכנסו שוב"); } err.textContent = e.message; }
  } });
  app.append(err, el("div", { class: "row" }, el("button", { type: "button", text: "חזרה", onclick: viewForm }), send));
}

/* ---- result */
function viewResult(payload) {
  clear(app); topbar();
  const { run, setup } = payload, sm = el("span", { class: "hint" });
  app.append(el("div", { class: "card" }, el("h2", { text: "משוב" }), el("div", { class: "hint", text: me.exercise.title + " | " + fmtDate(run.ts) })),
    el("div", { class: "card" }, resultBlock(setup, run)),
    el("div", { class: "row" },
      el("button", { type: "button", text: "שמור את הציר כ-CSV", onclick: () => { downloadText("dakira-route-" + today() + ".csv", runsToCsv([{ ...run, exerciseCode: "" }])); sm.textContent = ""; } }),
      el("button", { class: "primary", type: "button", text: "ציר חדש", onclick: viewForm }),
      el("button", { type: "button", text: "הצירים שלי", onclick: viewHome }), sm));
}

/* ---- boot */
async function boot() {
  try { me = await api("/me"); viewHome(); }
  catch (e) { me = null; viewJoin(e.status === 401 ? "" : e.message); }
}
boot();
