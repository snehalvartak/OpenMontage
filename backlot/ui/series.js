import { el, getJSON, mediaURL, thumbURL } from "/ui/lib.js";

const THEME_KEY = "backlot.theme";
document.documentElement.dataset.theme = localStorage.getItem(THEME_KEY) === "light" ? "light" : "dark";

const seriesId = decodeURIComponent(location.pathname.split("/s/")[1] || "");
const content = document.getElementById("content");

function fileURL(key) {
  return `/api/series/${encodeURIComponent(seriesId)}/file/${key.split("/").map(encodeURIComponent).join("/")}`;
}

function capitalise(s) {
  return s.charAt(0).toUpperCase() + s.slice(1);
}

function placeholder(text) {
  return el("span", { class: "lp-txt" }, text);
}

function section(title, ...children) {
  return [el("div", { class: "section-title" }, title), ...children];
}

function castCard(c) {
  const pic = el("div", { class: "lib-poster series-cast-pic" });
  if (c.layers && c.layers.length) {
    for (const key of c.layers) pic.append(el("img", { src: fileURL(key), alt: "" }));
  } else {
    pic.append(placeholder("NO PICTURE"));
  }
  const body = el("div", { class: "lib-body series-cast-body" },
    el("h3", {}, capitalise(c.id).toUpperCase()),
    el("div", { class: "lb-meta" }, el("span", { class: "chip" }, c.noun)),
    c.voice ? el("audio", { controls: "", preload: "none", src: fileURL(c.voice) }) : null,
    c.voice && c.voice_text ? el("p", { class: "series-cast-text" }, c.voice_text) : null,
  );
  return el("div", { class: "lib-card series-cast-card" }, pic, body);
}

function episodeCard(ep) {
  if (ep.missing) {
    return el("div", { class: "lib-card series-missing" },
      el("div", { class: "lib-poster" }, placeholder("MISSING FOLDER")),
      el("div", { class: "lib-body" }, el("h3", {}, ep.project_id.toUpperCase())));
  }
  const poster = el("div", { class: "lib-poster" });
  if (ep.poster) {
    poster.append(el("img", { src: thumbURL(ep.project_id, ep.poster, 640), loading: "lazy", alt: "" }));
  } else {
    poster.append(placeholder("NO MEDIA YET"));
  }
  const meta = el("div", { class: "lb-meta" },
    el("span", { class: "chip" }, ep.kind),
    ep.episode != null ? el("span", { class: "chip" }, `Ep ${ep.episode}`) : null,
    ep.render_count > 0 ? el("span", { class: "chip" }, `${ep.render_count} renders`) : null,
    ep.kind === "episode" ? el("a", { class: "chip", href: `/studio/${encodeURIComponent(ep.project_id)}` }, "Open Studio") : null,
  );
  const board = el("a", { href: `/p/${encodeURIComponent(ep.project_id)}`, style: "text-decoration:none;color:inherit" },
    poster,
    el("div", { class: "lib-body" }, el("h3", {}, (ep.title || ep.project_id).toUpperCase())),
  );
  return el("div", { class: "lib-card" },
    board,
    el("div", { class: "lib-body" }, meta),
  );
}

function tile(item, emptyText) {
  const thumb = el("div", { class: "lib-poster" });
  if (item.preview) {
    thumb.append(el("img", { src: thumbURL(seriesId, item.preview, 320), loading: "lazy", alt: "" }));
  } else {
    thumb.append(placeholder(emptyText));
  }
  return el("div", { class: "series-tile" },
    thumb,
    el("div", { class: "series-tile-name" }, item.name));
}

function render(state) {
  document.getElementById("title").textContent = state.title || seriesId;
  document.title = `Backlot — ${state.title || seriesId}`;
  document.getElementById("count").textContent = `${state.episodes.length} episodes`;
  document.getElementById("status").style.display = "none";

  const children = [];

  children.push(...section("CAST",
    state.cast.length
      ? el("div", { class: "lib-grid" }, state.cast.map(castCard))
      : el("p", { class: "hint" }, "No cast yet.")));

  children.push(...section("EPISODES & REELS",
    state.episodes.length
      ? el("div", { class: "lib-grid" }, state.episodes.map(episodeCard))
      : el("p", { class: "hint" }, "No episodes yet.")));

  children.push(...section("SETS",
    state.sets.length
      ? el("div", { class: "series-tiles" }, state.sets.map((s) => tile(s, "NO PREVIEW")))
      : el("p", { class: "hint" }, "No sets yet.")));

  children.push(...section("PROPS",
    state.props.length
      ? el("div", { class: "series-tiles" }, state.props.map((p) => tile(p, "NO PREVIEW")))
      : el("p", { class: "hint" }, "No props yet.")));

  if (state.bible) {
    children.push(el("p", { class: "hint" },
      el("a", { href: mediaURL(seriesId, state.bible), target: "_blank", rel: "noopener" }, "Open the series bible")));
  }

  content.replaceChildren(...children);
}

async function load() {
  try {
    const state = await getJSON(`/api/series/${encodeURIComponent(seriesId)}/state`);
    render(state);
  } catch (err) {
    console.error(err);
    const status = document.getElementById("status");
    status.textContent = "Could not load this series.";
  }
}

load();
