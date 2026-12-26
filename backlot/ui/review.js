// Backlot review: watch the render, circle problems, save issues per shot into projects/<id>/review/.
import { el, getJSON, mediaURL, subscribe } from "/ui/lib.js";

const projectId = decodeURIComponent(location.pathname.split("/review/")[1] || "");
const api = `/api/project/${encodeURIComponent(projectId)}/review/issues`;
const app = document.getElementById("app");
const ACTIONS = ["Fix keyframe (Draw Things)", "Re-render clip", "Trim / cut shorter", "Audio / voice", "Other"];
const STATUSES = ["open", "fixing", "fixed", "won't fix"];
const fmt = t => `${Math.floor(t / 60)}:${(t % 60).toFixed(2).padStart(5, "0")}`;
const fresh = path => fetch(mediaURL(projectId, path), { cache: "no-store" }).then(r => (r.ok ? r.json() : null));

const timeline = await fresh("review/shots.json");
if (!timeline) {
  app.append(el("p", { class: "empty" }, `No review/shots.json in projects/${projectId}. Ask the agent to generate the shot timeline.`));
  throw new Error("no shots.json");
}
const shots = timeline.shots;
const total = shots[shots.length - 1].t1;
let issues = [];
const shotAt = t => shots.find(s => t >= s.t0 && t < s.t1) || shots[shots.length - 1];

// ---- player + drawing overlay
const video = el("video", { src: mediaURL(projectId, timeline.video), preload: "auto" });
const canvas = el("canvas");
const ctx = canvas.getContext("2d");
new ResizeObserver(() => { canvas.width = canvas.clientWidth; canvas.height = canvas.clientHeight; }).observe(canvas);
let drawing = null;
canvas.addEventListener("pointerdown", e => { video.pause(); drawing = [e.offsetX, e.offsetY]; canvas.setPointerCapture(e.pointerId); });
canvas.addEventListener("pointermove", e => {
  if (!drawing) return;
  Object.assign(ctx, { strokeStyle: "#ff2d2d", lineWidth: 4, lineCap: "round" });
  ctx.beginPath(); ctx.moveTo(...drawing); ctx.lineTo(e.offsetX, e.offsetY); ctx.stroke();
  drawing = [e.offsetX, e.offsetY];
});
canvas.addEventListener("pointerup", () => { drawing = null; });
const clearMarks = () => ctx.clearRect(0, 0, canvas.width, canvas.height);
const toggle = () => (video.paused ? (clearMarks(), video.play()) : video.pause());
const fps = timeline.fps || 24;   // shots.json may carry the render fps; BF renders are 24, Remotion compositions 30
const step = d => { video.pause(); video.currentTime = Math.max(0, video.currentTime + d / fps); };   // d frames
const jump = s => { video.pause(); video.currentTime = Math.min(video.duration || Infinity, Math.max(0, video.currentTime + s)); };   // s seconds
const seek = t => { video.pause(); clearMarks(); video.currentTime = t; };

const clock = el("span", { class: "mono" }, "0:00.00");
const shotLabel = el("div", { id: "shot", class: "mono" });
const strip = el("div", { id: "strip" });
const cells = shots.map(s => {
  const c = el("div", { class: s.mode === "pilot" ? "pilot" : "", title: `${s.id} · ${s.kf || "card"} · ${fmt(s.t0)}`, style: `flex:${s.t1 - s.t0}` });
  c.addEventListener("click", () => seek(s.t0 + 0.05));
  strip.append(c);
  return c;
});
const note = el("input", { type: "text", placeholder: "What's wrong here? e.g. Siddhant's neck too long" });
const action = el("select", {}, ACTIONS.map(a => el("option", {}, a)));
const saveBtn = el("button", { class: "primary" }, "Save issue");

function paintPosition() {
  const t = video.currentTime, s = shotAt(t);
  clock.textContent = `${fmt(t)} / ${fmt(total)}`;
  shotLabel.textContent = `${s.id} · ${s.mode} · keyframe ${s.kf || "—"} · ${fmt(s.t0)}–${fmt(s.t1)}`;
  cells.forEach((c, i) => c.classList.toggle("cur", shots[i] === s));
}
video.addEventListener("timeupdate", paintPosition);
video.addEventListener("seeked", paintPosition);

saveBtn.addEventListener("click", async () => {
  video.pause();
  const W = video.videoWidth, H = video.videoHeight, o = el("canvas", { width: W, height: H + 90 }), g = o.getContext("2d");
  const t = video.currentTime, s = shotAt(t), text = note.value.trim() || "(no note)";
  g.drawImage(video, 0, 0, W, H); g.drawImage(canvas, 0, 0, W, H);
  g.fillStyle = "#000"; g.fillRect(0, H, W, 90);
  g.fillStyle = "#fff"; g.font = "bold 34px system-ui"; g.fillText(`${fmt(t)}  ${s.id}  —  ${text}`, 20, H + 58);
  saveBtn.disabled = true;
  const res = await fetch(api, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({
    t: +t.toFixed(2), shot: s.id, kf: s.kf, kf_path: s.kf_path, note: text, action: action.value, png: o.toDataURL("image/png") }) });
  saveBtn.disabled = false;
  if (!res.ok) return alert(`Save failed: ${res.status}`);
  note.value = ""; clearMarks(); await loadIssues();
});

addEventListener("keydown", e => {
  if (e.target.matches("input, select")) { if (e.key === "Enter" && e.target === note) saveBtn.click(); return; }
  if (e.code === "Space") { e.preventDefault(); toggle(); }
  if (e.code === "ArrowLeft") e.shiftKey ? jump(-1) : step(-1);
  if (e.code === "ArrowRight") e.shiftKey ? jump(1) : step(1);
});

// ---- issue list
const list = el("div", { class: "list" });
const count = el("span", { class: "pill" });
async function setStatus(n, status) {
  await fetch(`${api}/${n}`, { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ status }) });
  await loadIssues();
}
async function loadIssues() {
  issues = (await fresh("review/issues.json")) || [];
  const open = issues.filter(i => i.status !== "fixed" && i.status !== "won't fix");
  count.textContent = `${open.length} open / ${issues.length}`;
  cells.forEach((c, i) => {
    const mine = issues.filter(x => x.shot === shots[i].id);
    c.classList.toggle("has", mine.length > 0);
    c.classList.toggle("done", mine.length > 0 && mine.every(x => x.status === "fixed" || x.status === "won't fix"));
  });
  list.replaceChildren(...(issues.length ? [...issues].reverse().map(i => el("div", { class: `issue${i.status === "fixed" ? " fixed" : ""}` },
    el("img", { src: `${mediaURL(projectId, i.image)}?n=${i.n}`, onclick: () => seek(i.t), title: "Jump to this moment" }),
    el("div", {},
      el("div", { class: "mono" }, `#${i.n} · ${fmt(i.t)} · ${i.shot} · ${i.kf || "—"}`),
      el("div", { class: "note" }, i.note),
      el("div", { class: "row", style: "margin-top:0" },
        el("span", { class: "pill" }, i.action),
        (() => { const sel = el("select", { onchange: e => setStatus(i.n, e.target.value) }, STATUSES.map(s => el("option", {}, s))); sel.value = i.status; return sel; })())),
  )) : [el("p", { class: "empty" }, "No issues yet. Pause on a problem, circle it, type a note, Save.")]));
}

app.append(
  el("h1", {}, "Review", el("span", { class: "mono" }, projectId), el("a", { href: `/p/${encodeURIComponent(projectId)}` }, "← board")),
  el("div", {},
    el("div", { id: "stage" }, video, canvas),
    strip, shotLabel,
    el("div", { class: "row" },
      el("button", { onclick: toggle }, "Play / Pause"), el("button", { onclick: () => step(-1) }, "◀ frame"), el("button", { onclick: () => step(1) }, "frame ▶"),
      clock, el("span", { class: "mono", style: "margin-left:auto" }, "Space play · ←/→ frame · Shift+←/→ 1s · drag on picture to circle")),
    el("div", { class: "row" }, note, action, el("button", { onclick: clearMarks }, "Clear marks"), saveBtn)),
  el("div", {}, el("div", { class: "row", style: "margin:0 0 10px" }, el("strong", {}, "Issues"), count), list),
);
paintPosition();
await loadIssues();
subscribe(`/api/project/${encodeURIComponent(projectId)}/events`, () => loadIssues().catch(console.error));
