// Per-route learnings: every candidate the mapper builder considered, with
// its probability, support, and why it did or did not become a rule.
const params = new URLSearchParams(location.search);
const site = params.get("site") ?? "demo";
/** Which predictor's table to show; the server defaults to the one it serves. */
const method = params.get("method") ?? localStorage.getItem("pp-demo-mapper");

const STATUS = {
  rule: "rule",
  below_threshold: "below threshold",
  low_support: "low support",
  covered: "covered",
  over_cap: "over cap",
  same_as_backoff: "same as shorter history",
};
const SECTIONS = [
  ["land", "On landing", "Prefetched as soon as the page settles."],
  ["scroll", "Scroll", "Prefetched once the user scrolls this far."],
  ["dwell", "Dwell", "Prefetched once the user stays this long."],
  ["area", "Areas", "Prefetched once the pointer rests 300 ms in a group of links."],
  ["hover", "Hover candidates", "Prefetched once the pointer rests 100 ms on a link, only where hovering that link usually leads to a click."],
  ["form", "Forms", "Prefetched on the first focus or input in a form, where starting that form usually leads somewhere."],
];

const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);
const pct = (p) => `${(p * 100).toFixed(1)}%`;
const kindOf = (when) =>
  when === "land" ? "land" : "scroll" in when ? "scroll" : "dwell_ms" in when ? "dwell" : "area" in when ? "area" : "hover" in when ? "hover" : "form";
const labelOf = (when) => {
  switch (kindOf(when)) {
    case "land": return "land";
    case "scroll": return `scroll ≥ ${when.scroll}%`;
    case "dwell": return `dwell ≥ ${when.dwell_ms / 1000}s`;
    case "area": return `rest in <code>${esc(when.area)}</code>`;
    case "hover": return `hover <code>${esc(when.hover)}</code>`;
    default: return `start form <code>${esc(when.form)}</code>`;
  }
};
const afterOf = (after) => (after?.length ? ` after ${after.map((r) => `<code>${esc(r)}</code>`).join(" → ")}` : "");

let data;
let showMl = false;
let flushNote = "";

/** Rebuild the mapper now (learning mode) or re-read stored events (frozen), then reload. */
async function flush() {
  const res = await fetch("/pp/_debug/flush", { method: "POST" });
  const r = res.ok ? await res.json() : null;
  flushNote = !r
    ? `flush failed (${res.status})`
    : r.learning
      ? `${r.changed.length ? `rebuilt ${r.changed.join(" and ")} rules` : "no rule changes"} · ${r.open_sessions} sessions with a page still open`
      : "re-read stored events (the frozen mapper does not change)";
  await load();
}

async function load() {
  const res = await fetch(`/pp/_debug/learnings.json?site=${encodeURIComponent(site)}${method ? `&method=${encodeURIComponent(method)}` : ""}`);
  if (!res.ok) {
    document.getElementById("detail").innerHTML = `<p>Could not load learnings: ${res.status} ${esc((await res.json()).error ?? "")}</p>`;
    return;
  }
  data = await res.json();
  render();
}

function selected() {
  const route = decodeURIComponent(location.hash.slice(1));
  if (route in data.routes) return route;
  return Object.entries(data.routes).sort((a, b) => b[1].pageviews - a[1].pageviews)[0]?.[0];
}

function render() {
  const { mapper, options, pageviews, ml } = data;
  document.getElementById("summary").innerHTML = `
    <span class="brand">pp learnings · ${esc(site)}</span>
    <span>${pageviews} page views counted</span>
    <span>${mapper ? `${mapper.method} mapper v${mapper.version} (${mapper.pageviews} page views)` : "no mapper yet"}</span>
    <span>${["counter", "graph"].map((m) => (m === (mapper?.method ?? method) ? `<b>${m}</b>` : `<a href="?site=${encodeURIComponent(site)}&method=${m}${location.hash}">${m}</a>`)).join(" · ")}</span>
    <span>rule if p ≥ ${options.threshold}, n ≥ ${options.minSupport}, at most ${options.maxTargets} targets</span>
    ${ml ? `<label><input type="checkbox" id="ml"${showMl ? " checked" : ""}> show ML mapper v${ml.version}</label>` : ""}
    <button type="button" id="flush">Flush</button>${flushNote ? `<span>${esc(flushNote)}</span>` : ""}
    <a href="/">demo</a>`;
  document.getElementById("ml")?.addEventListener("change", (e) => {
    showMl = e.target.checked;
    render();
  });
  document.getElementById("flush").addEventListener("click", flush);

  const current = selected();
  document.getElementById("routes").innerHTML = Object.entries(data.routes)
    .map(([route, r]) => `<a href="#${encodeURIComponent(route)}"${route === current ? ' class="active"' : ""}><span>${esc(route)}</span><span class="count">${r.pageviews}</span></a>`)
    .join("");
  document.getElementById("detail").innerHTML = current ? detail(current, data.routes[current]) : "<p>No page views yet. Browse the demo, or run <code>pnpm synth</code>.</p>";
}

function detail(route, r) {
  const rules = r.conditions.reduce((n, c) => n + c.candidates.filter((x) => x.status === "rule").length, 0);
  let html = `<h1>${esc(route)}</h1>
    <p class="muted">${r.pageviews} page views · ${pct(r.exit_rate)} end the session · ${rules} prefetch targets in rules</p>`;
  if (showMl && data.ml) html += mlRules(data.ml.routes[route] ?? []);
  for (const [kind, title, help] of SECTIONS) {
    const conditions = r.conditions.filter((c) => kindOf(c.when) === kind);
    html += `<section><h2>${title}</h2><p class="muted">${help}</p>`;
    html += conditions.length ? conditions.map(condition).join("") : `<p class="muted">Nothing observed.</p>`;
    html += `</section>`;
  }
  return html;
}

function condition(c) {
  const shown = c.candidates.slice(0, 8);
  const hidden = c.candidates.length - shown.length;
  const suppresses = c.rule && c.after.length > 0 && !c.candidates.some((x) => x.status === "rule");
  return `<h3>${labelOf(c.when)}${afterOf(c.after)} <span class="muted">n = ${c.n}${suppresses ? " · rule with no targets: turns off the shorter rule here" : ""}</span></h3>
    <table><tr><th>next route</th><th>p</th><th></th><th>count</th><th>status</th></tr>
    ${shown
      .map((x) => `<tr><td class="route">${esc(x.route)}</td><td>${pct(x.p)}</td><td><span class="bar" style="width:${Math.round(x.p * 120)}px"></span></td><td>${x.count}</td><td><span class="badge ${x.status}">${STATUS[x.status]}</span></td></tr>`)
      .join("")}
    ${hidden > 0 ? `<tr><td class="muted" colspan="5">${hidden} more, all less likely</td></tr>` : ""}
    ${c.candidates.length === 0 ? `<tr><td class="muted" colspan="5">every page view ended the session</td></tr>` : ""}
    </table>`;
}

function mlRules(rules) {
  const rows = rules.flatMap((rule) =>
    rule.prefetch.map((t, i) => `<tr><td>${i === 0 ? labelOf(rule.when) + afterOf(rule.after) : ""}</td><td class="route">${esc(t.route)}</td><td>${pct(t.p)}</td></tr>`),
  );
  return `<section class="ml"><h2>ML mapper rules</h2>${
    rows.length ? `<table><tr><th>when</th><th>prefetch</th><th>p</th></tr>${rows.join("")}</table>` : `<p class="muted">No ML rules for this route.</p>`
  }</section>`;
}

window.addEventListener("hashchange", () => data && render());
await load();
