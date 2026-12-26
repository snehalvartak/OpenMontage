import { el, getJSON, mediaURL, fmtDuration } from "/ui/lib.js";

const THEME_KEY = "backlot.theme";
document.documentElement.dataset.theme = localStorage.getItem(THEME_KEY) === "light" ? "light" : "dark";

const pid = decodeURIComponent(location.pathname.split("/studio/")[1] || "");
const enc = encodeURIComponent;
const GPU_BUSY = "The GPU is busy with another job; try again when it finishes.";

const state = {
  data: null,       // GET shots response
  shot: null,       // {scene, shot} currently selected
  take: null,       // "delivered" or a take number
  range: null,      // {t0, t1} seconds, or null
  duration: 0,      // video duration in seconds
  base: null,       // baseline settings of the selected shot
  job: null,        // last GET /api/studio/job payload (or null)
  doneJob: null,    // id of the last finished job we handled
  first: true,
  issues: [],
  busy: false,      // a POST is in flight
};
const ui = {};
let dragFrom = null;
let pollTimer = null;

const takeName = (n) => `t${String(n).padStart(3, "0")}`;
const isLocked = (sh) => Boolean(sh.composite) || sh.mode === "still";
const allShots = () => (state.data?.scenes || []).flatMap((sc) => sc.shots.map((shot) => ({ scene: sc.name, shot })));
const findShot = (scene, sid) => allShots().find((x) => x.scene === scene && x.shot.id === sid) || null;
const takeObj = () => {
  const sh = state.shot?.shot;
  if (!sh || state.take === "delivered") return null;
  return (sh.takes || []).find((t) => t.n === state.take) || null;
};
const jobRunning = () => Boolean(state.job?.running);
const setMsg = (text) => ui.msg.replaceChildren(text || "");

function fromHash() {
  const [scene, sid] = decodeURIComponent(location.hash.slice(1)).split("/");
  return scene && sid ? { scene, sid, take: undefined } : null;
}

// ---- layout ---------------------------------------------------------------

function buildLayout() {
  ui.filter = el("input", { type: "search", class: "studio-filter", placeholder: "Filter by id or prompt", "aria-label": "Filter shots", oninput: renderShots });
  ui.shots = el("div", { class: "studio-shots" });

  ui.video = el("video", { class: "studio-video", controls: "", preload: "metadata", onloadedmetadata: onMeta });
  ui.band = el("div", { class: "studio-band" });
  ui.bar = el("div", { class: "studio-bar", title: "Drag to select the range to retake",
    onpointerdown: barDown, onpointermove: barMove, onpointerup: barUp, onpointercancel: barUp }, ui.band);
  ui.rangeLabel = el("span", { class: "studio-muted" });
  ui.t0 = el("input", { type: "number", class: "studio-num", step: "0.01", min: "0", "aria-label": "Range start (s)", onchange: rangeFromInputs });
  ui.t1 = el("input", { type: "number", class: "studio-num", step: "0.01", min: "0", "aria-label": "Range end (s)", onchange: rangeFromInputs });
  ui.clear = el("button", { type: "button", class: "studio-btn", onclick: () => setRange(null, null) }, "Clear range");
  ui.retakeHint = el("p", { class: "hint studio-hint" });
  ui.takes = el("div", { class: "studio-takes" });
  ui.review = el("div", { class: "studio-review" });
  ui.jobText = el("div", {});
  ui.jobLog = el("div", { class: "studio-log" });

  ui.prompt = el("textarea", { class: "studio-ta", rows: "6", "aria-label": "Prompt" });
  ui.seed = el("input", { type: "number", step: "1", "aria-label": "Seed offset" });
  ui.end = el("input", { type: "number", step: "0.05", min: "0", max: "1", "aria-label": "End pin weight" });
  ui.mid = el("input", { type: "number", step: "0.05", min: "0", max: "1", "aria-label": "Mid pull" });
  ui.off = el("input", { type: "number", step: "0.05", "aria-label": "Audio offset in seconds" });
  ui.offRow = el("label", { class: "studio-field" }, "Audio offset (a2v) [s]", ui.off);
  ui.genBtn = el("button", { type: "button", class: "studio-btn primary", onclick: generate }, "Generate take");
  ui.retakeBtn = el("button", { type: "button", class: "studio-btn", onclick: retake }, "Retake selection");
  ui.useBtn = el("button", { type: "button", class: "studio-btn", onclick: useTake }, "Use this take");
  ui.msg = el("p", { class: "hint studio-msg", role: "status" });

  const shotsCol = el("aside", { class: "studio-col" }, ui.filter, ui.shots);
  const playerCol = el("section", { class: "studio-col" },
    ui.video,
    ui.bar,
    el("div", { class: "studio-rangerow" }, ui.rangeLabel, ui.t0, el("span", {}, "–"), ui.t1, ui.clear),
    ui.retakeHint,
    el("div", { class: "section-title" }, "Takes"),
    ui.takes,
    ui.review,
    el("div", { class: "studio-job" }, el("div", { class: "section-title" }, "Job"), ui.jobText, ui.jobLog));
  const settingsCol = el("aside", { class: "studio-col" },
    el("div", { class: "section-title" }, "Settings"),
    el("label", { class: "studio-field" }, "Prompt", ui.prompt),
    el("label", { class: "studio-field" }, "Seed offset", ui.seed),
    el("label", { class: "studio-field" }, "End pin weight (0–1)", ui.end),
    el("label", { class: "studio-field" }, "Mid pull (0–1)", ui.mid),
    ui.offRow,
    el("div", { class: "studio-actions" }, ui.genBtn, ui.retakeBtn, ui.useBtn),
    ui.msg);

  document.getElementById("content").replaceChildren(el("div", { class: "studio-cols" }, shotsCol, playerCol, settingsCol));
}

// ---- shot list ------------------------------------------------------------

function renderShots() {
  const q = ui.filter.value.trim().toLowerCase();
  const nodes = [];
  for (const sc of state.data?.scenes || []) {
    const shots = sc.shots.filter((sh) => !q || sh.id.toLowerCase().includes(q) || (sh.prompt || "").toLowerCase().includes(q));
    if (!shots.length) continue;
    nodes.push(el("div", { class: "studio-scene" }, sc.name, sc.module ? el("span", { class: "studio-muted" }, ` ${sc.module}`) : null));
    for (const sh of shots) nodes.push(shotRow(sc.name, sh));
  }
  if (!state.data) nodes.push(el("p", { class: "hint" }, "Loading shots…"));
  else if (!nodes.length) nodes.push(el("p", { class: "hint" }, q ? "No shots match." : "No shots."));
  ui.shots.replaceChildren(...nodes);
}

function shotRow(scene, sh) {
  const selected = Boolean(state.shot && state.shot.scene === scene && state.shot.shot.id === sh.id);
  const locked = isLocked(sh);
  return el("button", {
      type: "button",
      class: `studio-shot${selected ? " is-selected" : ""}${locked ? " is-locked" : ""}`,
      "aria-pressed": String(selected),
      title: locked ? "Composite and still shots can be viewed, not generated" : "",
      onclick: () => {
        const same = Boolean(state.shot && state.shot.scene === scene && state.shot.shot.id === sh.id);
        openShot(scene, sh.id, same ? state.take : undefined);
      },
    },
    el("span", { class: "studio-sid" }, sh.id),
    el("span", { class: "chip" }, sh.mode || "?"),
    sh.len != null ? el("span", { class: "studio-muted" }, `${sh.len}s`) : null,
    sh.takes && sh.takes.length ? el("span", { class: "studio-dot", title: "has studio takes" }, "●") : null);
}

// Select a shot and a take ("delivered", a take number, "last" = newest take, or undefined = default).
function openShot(scene, sid, take) {
  const found = findShot(scene, sid);
  if (!found) return false;
  const sh = found.shot;
  const tks = sh.takes || [];
  const newest = tks.reduce((m, t) => (m == null || t.n > m ? t.n : m), null);
  if (take === "last") take = newest;
  const takeOk = take === "delivered" ? Boolean(sh.delivered) : tks.some((t) => t.n === take);
  state.shot = found;
  state.take = takeOk ? take : sh.delivered ? "delivered" : newest;
  state.range = null;
  history.replaceState(null, "", `#${scene}/${sid}`);
  renderShots();
  renderPlayer();
  renderSettings();
  renderReview();
  syncRange();
  return true;
}

// ---- player ---------------------------------------------------------------

function takeChip(key, label, meta) {
  const active = state.take === key;
  return el("button", {
      type: "button",
      class: `studio-take${active ? " is-active" : ""}`,
      "aria-pressed": String(active),
      onclick: () => selectTake(key),
    },
    el("span", { class: "studio-take-name" }, label),
    meta ? el("span", { class: "studio-muted" }, meta) : null);
}

function selectTake(key) {
  if (state.take === key) return;
  state.take = key;
  state.range = null;
  renderPlayer();
  syncRange();
}

function renderPlayer() {
  const sh = state.shot?.shot;
  const tk = takeObj();
  const path = sh && (state.take === "delivered" ? sh.delivered : tk?.mp4);
  state.duration = 0;
  if (path) {
    ui.video.src = mediaURL(pid, path);
  } else {
    ui.video.removeAttribute("src");
    ui.video.load();
  }
  if (!sh) {
    ui.takes.replaceChildren(el("p", { class: "hint" }, "Select a shot."));
    return;
  }
  const chips = [];
  if (sh.delivered) chips.push(takeChip("delivered", "Delivered", null));
  for (const t of sh.takes || []) {
    const meta = t.meta || {};
    chips.push(takeChip(t.n, takeName(t.n), [meta.kind, meta.created, meta.status].filter(Boolean).join(" · ")));
  }
  ui.takes.replaceChildren(...(chips.length ? chips : [el("p", { class: "hint" }, "No takes yet.")]));
}

function onMeta() {
  state.duration = Number.isFinite(ui.video.duration) ? ui.video.duration : 0;
  syncRange();
}

function renderReview() {
  const sh = state.shot?.shot;
  const mine = sh ? state.issues.filter((i) => i && i.shot === sh.id) : [];
  ui.review.replaceChildren(...(mine.length
    ? [el("div", { class: "section-title" }, "Review notes for this shot"),
       ...mine.map((i) => el("div", { class: "studio-note" }, el("span", { class: "chip" }, i.status || "open"), " ", i.note || ""))]
    : []));
}

async function loadIssues() {
  try {
    const res = await fetch(mediaURL(pid, "review/issues.json"), { cache: "no-store" });
    if (res.status === 404) {
      state.issues = [];
    } else {
      if (!res.ok) throw new Error(`${res.status}`);
      const r = await res.json();
      state.issues = Array.isArray(r) ? r : [];
    }
  } catch {
    state.issues = [];
  }
  renderReview();
}

// ---- range selector -------------------------------------------------------

function timeAt(ev) {
  const r = ui.bar.getBoundingClientRect();
  const f = Math.min(1, Math.max(0, (ev.clientX - r.left) / r.width));
  return Math.round(f * state.duration * 100) / 100;
}

function setRange(a, b) {
  if (a == null || b == null) {
    state.range = null;
  } else {
    const lo = Math.min(a, b);
    const hi = Math.max(a, b);
    state.range = hi - lo >= 0.01 ? { t0: lo, t1: hi } : null;
  }
  syncRange();
}

function barDown(ev) {
  if (!state.duration) return;
  dragFrom = timeAt(ev);
  ui.bar.setPointerCapture(ev.pointerId);
  setRange(dragFrom, dragFrom);
}

function barMove(ev) {
  if (dragFrom != null) setRange(dragFrom, timeAt(ev));
}

function barUp(ev) {
  if (dragFrom == null) return;
  setRange(dragFrom, timeAt(ev));
  dragFrom = null;
}

function rangeFromInputs() {
  const t0 = parseFloat(ui.t0.value);
  const t1 = parseFloat(ui.t1.value);
  if (!Number.isFinite(t0) || !Number.isFinite(t1)) {
    syncRange();
    return;
  }
  const max = state.duration || Infinity;
  const a = Math.min(max, Math.max(0, t0));
  const b = Math.min(max, Math.max(0, t1));
  if (a >= b) {
    setMsg("Start must be before end.");
    syncRange();
    return;
  }
  setRange(a, b);
}

function syncRange() {
  const r = state.range;
  const d = state.duration;
  ui.band.hidden = !r || !d;
  if (r && d) {
    ui.band.style.left = `${(r.t0 / d) * 100}%`;
    ui.band.style.width = `${((r.t1 - r.t0) / d) * 100}%`;
  }
  ui.t0.value = r ? r.t0.toFixed(2) : "";
  ui.t1.value = r ? r.t1.toFixed(2) : "";
  ui.rangeLabel.replaceChildren(r ? `Retake ${r.t0.toFixed(2)}–${r.t1.toFixed(2)} s` : "No range selected");
  ui.clear.disabled = !r;
  updateButtons();
}

// ---- settings and buttons -------------------------------------------------

function renderSettings() {
  const sh = state.shot?.shot;
  const isA2v = sh?.mode === "a2v";
  state.base = sh ? {
    prompt: sh.prompt || "",
    seed: sh.seed_offset ?? 0,
    end: sh.end_w ?? 1,
    mid: sh.mid ?? 0,
    off: sh.off ?? (isA2v ? 0.3 : 0),
  } : null;
  const b = state.base || { prompt: "", seed: 0, end: 1, mid: 0, off: 0 };
  ui.prompt.value = b.prompt;
  ui.seed.value = b.seed;
  ui.end.value = b.end;
  ui.mid.value = b.mid;
  ui.off.value = b.off;
  ui.offRow.style.display = isA2v ? "" : "none";
}

// Overrides only for the values that differ from the shot's own settings.
function readOverrides() {
  const b = state.base;
  const num = (input) => (input.value.trim() !== "" && Number.isFinite(Number(input.value)) ? Number(input.value) : null);
  const hasOff = ui.offRow.style.display !== "none";
  const seed = num(ui.seed);
  const end = num(ui.end);
  const mid = num(ui.mid);
  const off = num(ui.off);
  if (seed == null || end == null || mid == null || (hasOff && off == null)) return { error: "Enter numbers in the settings." };
  if (end < 0 || end > 1 || mid < 0 || mid > 1) return { error: "End pin weight and mid pull must be between 0 and 1." };
  const o = {};
  if (ui.prompt.value !== b.prompt) o.prompt = ui.prompt.value;
  if (seed !== b.seed) o.seed_offset = seed;
  if (end !== b.end) o.end_w = end;
  if (mid !== b.mid) o.mid = mid;
  if (hasOff && off !== b.off) o.off = off;
  return { overrides: o };
}

function updateButtons() {
  const sh = state.shot?.shot;
  const busy = jobRunning() || state.busy;
  const tk = takeObj();
  const r = state.range;
  const locked = !sh || isLocked(sh);
  ui.genBtn.disabled = busy || locked;
  ui.retakeBtn.disabled = busy || locked || !tk || !r;
  ui.useBtn.disabled = busy || !tk;
  let hint = "";
  if (sh && !tk) hint = "Retake needs a studio take: Delivered has no raw clip, so pick a studio take.";
  else if (sh && !r) hint = "Drag on the bar (or type start and end) to choose the range to retake.";
  ui.retakeHint.replaceChildren(hint);
}

async function post(body) {
  state.busy = true;
  updateButtons();
  try {
    const res = await fetch(`/api/studio/${enc(pid)}/jobs`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    const data = await res.json().catch(() => ({}));
    if (res.status === 409) {
      setMsg(GPU_BUSY);
      return null;
    }
    if (!res.ok) {
      setMsg(String(data.detail || `Request failed (${res.status}).`));
      return null;
    }
    return data;
  } catch {
    setMsg("Could not reach the server.");
    return null;
  } finally {
    state.busy = false;
    updateButtons();
  }
}

async function generate() {
  const sh = state.shot;
  if (!sh) return;
  const r = readOverrides();
  if (r.error) {
    setMsg(r.error);
    return;
  }
  const res = await post({ action: "take", scene: sh.scene, sid: sh.shot.id, overrides: r.overrides });
  if (res) {
    setMsg(`Started a take for ${sh.shot.id}.`);
    pollNow();
  }
}

async function retake() {
  const sh = state.shot;
  const tk = takeObj();
  const r = state.range;
  if (!sh || !tk || !r) return;
  const body = { action: "retake", scene: sh.scene, sid: sh.shot.id, n: tk.n, t0: r.t0, t1: r.t1 };
  if (ui.prompt.value !== (sh.shot.prompt || "")) body.prompt = ui.prompt.value;
  const res = await post(body);
  if (res) {
    setMsg(`Started a retake of ${takeName(tk.n)} for ${sh.shot.id}.`);
    pollNow();
  }
}

async function useTake() {
  const sh = state.shot;
  const tk = takeObj();
  if (!sh || !tk) return;
  if (!confirm(`Use take ${tk.n} as the delivered ${sh.shot.id}? The current one is kept in _studio_prev.`)) return;
  const res = await post({ action: "use", scene: sh.scene, sid: sh.shot.id, n: tk.n });
  if (!res) return;
  setMsg(`Take ${tk.n} is now the delivered ${sh.shot.id}.`);
  await loadShots({ scene: sh.scene, sid: sh.shot.id, take: "delivered" });
}

// ---- job panel ------------------------------------------------------------

function estimateFor(j) {
  const sh = findShot(j.scene, j.sid)?.shot;
  const s = Number(sh?.seconds);
  if (!sh || sh.seconds == null || !Number.isFinite(s)) return "";
  return fmtDuration(j.action === "retake" ? s * 1.1 : s);
}

function renderJob() {
  const j = state.job;
  if (!j) {
    ui.jobText.replaceChildren("No job running.");
    ui.jobLog.replaceChildren();
    return;
  }
  if (j.running) {
    const elapsed = fmtDuration(Date.now() / 1000 - j.started);
    const est = estimateFor(j);
    const where = j.pid === pid ? "" : `${j.pid} · `;   // another episode's job still shows: the GPU is busy
    ui.jobText.replaceChildren(`running ${where}${j.action} · ${j.sid} · ${elapsed}${j.pid === pid && est ? `/~${est}` : ""}`);
  } else {
    const ok = j.returncode === 0 && !j.result?.error;
    ui.jobText.replaceChildren(`last ${j.pid === pid ? "" : `${j.pid} · `}${j.action} · ${j.sid} · ${ok ? "finished" : "failed"}`);
  }
  ui.jobLog.replaceChildren(...(j.log_tail || []).slice(-3).map((line) => el("div", {}, line)));
}

async function onJobDone(job) {
  const r = job.result || {};
  const ok = job.returncode === 0 && !r.error;
  if (r.error === "gpu busy") setMsg(GPU_BUSY);
  else if (!ok) setMsg(`The ${job.action} job for ${job.sid} failed${r.error ? `: ${r.error}` : ` (exit ${job.returncode}); see the log below`}.`);
  else setMsg(`The ${job.action} job for ${job.sid} finished.`);
  const shownShot = state.shot && state.shot.scene === job.scene && state.shot.shot.id === job.sid;
  await loadShots(shownShot ? { scene: job.scene, sid: job.sid, take: ok ? "last" : state.take } : undefined);
}

function pollNow() {
  clearTimeout(pollTimer);
  pollJob();
}

async function pollJob() {
  let job;
  try {
    const r = await getJSON("/api/studio/job");
    job = r.job ? r : null;
  } catch {
    ui.jobText.replaceChildren("Could not read the job status.");
    clearTimeout(pollTimer);
    pollTimer = setTimeout(pollJob, 10000);
    return;
  }
  state.job = job;
  if (state.first) {
    state.first = false;
    if (job && !job.running) state.doneJob = job.job;
  }
  renderJob();
  if (job && !job.running && job.job !== state.doneJob) {
    state.doneJob = job.job;
    // One GPU job slot is shared by every episode: only our own finished job may reload shots or pick a take.
    if (job.pid === pid) await onJobDone(job);
  }
  updateButtons();
  clearTimeout(pollTimer);
  pollTimer = setTimeout(pollJob, job?.running ? 2000 : 10000);
}

// ---- loading --------------------------------------------------------------

async function loadShots(target) {
  const want = target || (state.shot ? { scene: state.shot.scene, sid: state.shot.shot.id, take: state.take } : fromHash());
  try {
    state.data = await getJSON(`/api/studio/${enc(pid)}/shots`);
  } catch (err) {
    console.error(err);
    const status = document.getElementById("status");
    status.replaceChildren("Could not load the shot list.");
    status.style.display = "";
    return;
  }
  document.getElementById("status").style.display = "none";
  if (!(want && openShot(want.scene, want.sid, want.take))) {
    state.shot = null;
    state.take = null;
    renderShots();
    renderPlayer();
    renderSettings();
    renderReview();
    syncRange();
  }
}

async function loadSeriesLink() {
  try {
    const list = await getJSON("/api/projects");
    const entry = list.find((p) => p.project_id === pid);
    if (entry?.series) document.getElementById("series-link").setAttribute("href", `/s/${enc(entry.series)}`);
  } catch {
    // keep the "/" fallback
  }
}

function init() {
  document.getElementById("title").replaceChildren(pid);
  document.title = `Backlot — Studio · ${pid}`;
  document.getElementById("board-link").setAttribute("href", `/p/${enc(pid)}`);
  buildLayout();
  window.addEventListener("hashchange", () => {
    const w = fromHash();
    if (w && !(state.shot && state.shot.scene === w.scene && state.shot.shot.id === w.sid)) openShot(w.scene, w.sid);
  });
  renderSettings();
  renderPlayer();
  syncRange();
  loadSeriesLink();
  loadIssues();
  loadShots();
  pollJob();
}

init();
