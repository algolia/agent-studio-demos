/* ───────────────────────────────────────────────────────────────
   app.js: search prefetch, before and after, on one question.

   Two main-demo lanes, locked to the race's two arms, and the numbers
   their stream readers measure. Live only, on the agents named in the
   page's demo blocks (demos.mjs): prefetchDemo or main-demo's mainDemo for
   the catalog, one block each for the other use cases. Run is on from the
   first paint, and nothing runs until it is pressed: every run makes real
   model calls. A lane that cannot answer says so in its own alert line.
   ─────────────────────────────────────────────────────────────── */

import { liteClient } from "algoliasearch/lite";
import { mountLane } from "../main-demo/lane.js";
import { demoHost } from "../main-demo/configs.mjs";
import { LANES, PHASES, axis, laneEnd, liveReadiness, pageConfig, phases, questionOf, rows, tickText } from "./compare.mjs";
import { ms } from "../main-demo/stream.mjs";
import { afterRun, laneFailure, stillRunning } from "./outcome.mjs";
import { demoConfig, demoOf } from "./demos.mjs";

// the page names its use case; the demo says which config blocks hold its agents
const DEMO = demoOf(document.documentElement.dataset.demo);
const { block: mainDemo, name: blockName } = pageConfig(window.DEMO_CONFIG, DEMO.blocks);
const CFG = demoConfig(DEMO, mainDemo);
CFG.host = demoHost(mainDemo);

const $ = (id) => document.getElementById(id);
const el = {
  run: $("run"), check: $("check"), lanes: $("lanes"),
  form: $("ask-form"), ask: $("ask"), chips: $("chips"), score: $("score"), race: $("race"),
  lane: { a: $("lane-a"), b: $("lane-b") }, err: { a: $("err-a"), b: $("err-b") },
  sum: null, tabs: null, more: { a: null, b: null },
};

const state = { running: false, ready: null, check: null };
const lanes = { a: null, b: null };
const seen = { a: null, b: null };
/** when each lane's question went out, so a running lane draws to the live edge */
const liveSince = { a: 0, b: 0 };
/** how long the page waits for both lanes before it says which one is still running */
const RUN_TIMEOUT_MS = 120000;
let frame = 0;
let ticker = 0;

const pause = (t) => new Promise((r) => setTimeout(r, t));
const terminal = (r) => Boolean(r && r.view) && (r.view.status === "done" || r.view.status === "error");

/** a lane whose turn is still being read */
function isLive(key) {
  const r = seen[key];
  return Boolean(r && r.view) && !terminal(r);
}

/**
 * Where a lane's bar ends: its settled total, or the wall clock while it still
 * runs. The stream goes quiet while the model thinks, so without the clock a
 * running lane would look finished at its last event.
 */
function liveEndOf(key) {
  const r = seen[key];
  if (!r || !r.view) return null;
  const end = laneEnd(r);
  if (terminal(r)) return end;
  const since = liveSince[key] || performance.now();
  return Math.max(Number.isFinite(end) ? end : 0, performance.now() - since);
}

async function until(pred, timeout) {
  const t0 = performance.now();
  while (!pred()) {
    if (performance.now() - t0 > timeout) return false;
    await pause(100);
  }
  return true;
}

/** main-demo's local run keeps its map in variants.json; a deploy carries it in config.js */
async function localVariants() {
  try {
    const res = await fetch("../main-demo/variants.json", { cache: "no-store" });
    if (!res.ok) return null;
    const j = await res.json();
    return (j && j.variants) || null;
  } catch (_) {
    return null;
  }
}

/* ── The table ─────────────────────────────────────────────────── */

function cell(tag, text, cls) {
  const n = document.createElement(tag);
  if (cls) n.className = cls;
  if (text !== undefined) n.append(text);
  return n;
}

function valueCell(r, k) {
  const td = cell("td", undefined, "pf-v" + (r.known[k] ? "" : " is-blank"));
  td.append(cell("span", r[k], "pf-num"));
  return td;
}

function renderScore() {
  frame = 0;
  const grid = cell("table");
  const cols = cell("colgroup");
  for (const c of ["pf-c-m", "pf-c-v", "pf-c-v", "pf-c-d"]) cols.append(cell("col", undefined, c));
  grid.append(cols);
  const head = cell("tr");
  head.append(cell("td", "", "pf-m"));
  for (const l of LANES) {
    const th = cell("th", l.label, "pf-col" + (l.key === "b" ? " is-on" : ""));
    th.scope = "col";
    head.append(th);
  }
  const d = cell("th", "Change", "pf-d");
  d.scope = "col";
  d.title = "With prefetch minus without, in this one run";
  head.append(d);
  const thead = cell("thead");
  thead.append(head);
  grid.append(thead);
  const body = cell("tbody");
  const table = rows(seen);
  for (const r of table) {
    const tr = cell("tr", undefined, r.lead ? "is-lead" : "");
    const th = cell("th", r.label, "pf-m");
    th.scope = "row";
    tr.append(th, valueCell(r, "a"), valueCell(r, "b"), cell("td", r.diff, "pf-d"));
    body.append(tr);
  }
  grid.append(body);
  el.score.replaceChildren(grid);
  renderSum(table);
  renderRace();
  renderErrors();
  for (const l of LANES) fitMore(l.key);
  // a running lane's bar must keep reaching the live edge, event or not
  if (LANES.some((l) => isLive(l.key))) {
    clearTimeout(ticker);
    ticker = setTimeout(scheduleScore, 500);
  }
}

/* ── The timeline: both lanes on one time axis ─────────────────── */

const PHASE = Object.fromEntries(PHASES.map((p) => [p.id, p]));

/** one lane's row: its name, its phases end to end, and when its answer was complete */
function raceRow(l, scale) {
  const r = seen[l.key];
  const v = r && r.view;
  const liveEnd = liveEndOf(l.key);
  const parts = phases(v, liveEnd);
  const row = cell("div", undefined, "pf-tl-row" + (l.key === "b" ? " is-on" : ""));
  const track = cell("div", undefined, "pf-tl-track");
  track.setAttribute("role", "img");
  track.setAttribute("aria-label", parts.length
    ? `${l.label}: ` + parts.map((p) => `${PHASE[p.kind].short} ${ms(p.end - p.start)}`).join(", ")
    : `${l.label}: no run yet`);
  for (const p of parts) {
    const seg = cell("span", undefined, "pf-seg is-" + p.kind);
    seg.style.left = `${(p.start / scale) * 100}%`;
    seg.style.width = `${((p.end - p.start) / scale) * 100}%`;
    const d = ms(p.end - p.start);
    seg.title = `${PHASE[p.kind].label}${p.name ? ` (${p.name})` : ""}: ${d}`;
    seg.append(cell("b", PHASE[p.kind].short), cell("i", d));
    track.append(seg);
  }
  const live = v && (v.status === "sending" || v.status === "streaming");
  const failed = laneFailure(v);
  const end = failed ? "no answer" : !v ? "" : live ? `${ms(liveEnd)}…` : ms(v.total);
  const endCell = cell("span", end, "pf-tl-end" + (live ? " is-live" : ""));
  if (live) endCell.title = "Still running";
  row.append(cell("span", l.label, "pf-tl-name"), track, endCell);
  return row;
}

function renderRace() {
  const { max, ticks } = axis(...LANES.map((l) => liveEndOf(l.key)));
  const scale = max || 1;
  const box = cell("div", undefined, "pf-tl");
  for (const l of LANES) box.append(raceRow(l, scale));
  const scaleRow = cell("div", undefined, "pf-tl-row is-axis");
  const ax = cell("div", undefined, "pf-tl-axis");
  ax.setAttribute("aria-hidden", "true");
  for (const t of ticks) {
    const tick = cell("span", tickText(t), "pf-tick");
    tick.style.left = `${(t / scale) * 100}%`;
    ax.append(tick);
  }
  ax.dataset.n = String(ticks.length);
  scaleRow.append(cell("span", "", "pf-tl-name"), ax, cell("span", "", "pf-tl-end"));
  if (ticks.length) box.append(scaleRow);
  else box.append(cell("p", "Both agents get the question at the same moment. Their time shows here, on one scale.", "pf-tl-empty"));
  const key = cell("ul", undefined, "pf-tl-key");
  const had = new Set(LANES.flatMap((l) => phases(seen[l.key] && seen[l.key].view).map((p) => p.kind)));
  for (const p of PHASES) key.append(cell("li", p.label, "is-" + p.id + (had.has(p.id) ? "" : " is-absent")));
  el.race.replaceChildren(box, key);
}

/* ── On a phone: the numbers first, then one answer at a time ──── */

const SUM = [
  { id: "modelCalls", unit: (one) => (one ? "model call" : "model calls"), lead: true },
  { id: "ttft", unit: () => "first words" },
  { id: "total", unit: () => "full answer" },
];

/** each lane's headline numbers, side by side: what the table says, read at a glance */
function renderSum(table) {
  const started = LANES.some((l) => seen[l.key] && seen[l.key].view);
  el.sum.hidden = !started;
  const by = Object.fromEntries(table.map((r) => [r.id, r]));
  el.sum.replaceChildren(...LANES.map((l) => {
    const box = cell("div", undefined, "pf-sum-lane" + (l.key === "b" ? " is-on" : ""));
    box.append(cell("p", l.label, "pf-sum-h"));
    for (const m of SUM) {
      const r = by[m.id];
      const line = cell("p", undefined, "pf-sum-v" + (m.lead ? " is-lead" : "") + (r.known[l.key] ? "" : " is-blank"));
      line.append(cell("b", r[l.key]), " ", cell("span", m.unit(r[l.key] === "1")));
      box.append(line);
    }
    return box;
  }));
  for (const b of el.tabs.children) {
    const t = by.total[b.dataset.lane];
    b.querySelector("i").textContent = by.total.known[b.dataset.lane] ? t : "";
  }
}

/** a phone shows one lane at a time; both keep running */
function showLane(key) {
  el.lanes.dataset.show = key;
  for (const b of el.tabs.children) b.setAttribute("aria-selected", String(b.dataset.lane === key));
  fitMore(key);
}

/** the long answer folds on a phone, with one tap to open it */
function fitMore(key) {
  const wrap = el.lane[key].parentElement;
  const chat = el.lane[key].querySelector(".lane-chat");
  const over = !wrap.classList.contains("is-full") && Boolean(chat) && chat.scrollHeight > chat.clientHeight + 2;
  wrap.classList.toggle("is-clamped", over);
  el.more[key].hidden = !over;
}

/** the phone's pieces: the numbers above the timeline, the tabs above the lanes, a fold under each */
function mountPhone() {
  el.sum = cell("section", undefined, "pf-sum");
  el.sum.id = "sum";
  el.sum.setAttribute("aria-label", "The numbers");
  el.sum.hidden = true;
  el.race.before(el.sum);
  el.tabs = cell("div", undefined, "pf-tabs");
  el.tabs.setAttribute("role", "tablist");
  el.tabs.setAttribute("aria-label", "Answers");
  for (const l of LANES) {
    const b = cell("button", undefined, "pf-tab");
    b.type = "button";
    b.setAttribute("role", "tab");
    b.setAttribute("aria-controls", el.lane[l.key].id);
    b.dataset.lane = l.key;
    b.append(cell("span", l.label), cell("i"));
    b.addEventListener("click", () => showLane(l.key));
    el.tabs.append(b);
  }
  el.lanes.before(el.tabs);
  for (const l of LANES) {
    const b = cell("button", "Show the whole answer", "pf-more");
    b.type = "button";
    b.hidden = true;
    b.addEventListener("click", () => { el.lane[l.key].parentElement.classList.add("is-full"); fitMore(l.key); });
    el.lane[l.key].parentElement.append(b);
    el.more[l.key] = b;
  }
  showLane("b");
  // a rotated phone, or a window dragged narrow, folds or unfolds the answers
  window.matchMedia("(max-width: 560px)").addEventListener("change", () => { for (const l of LANES) fitMore(l.key); });
}

function scheduleScore() {
  if (!frame) frame = requestAnimationFrame(renderScore);
}

/** a lane with no answer says so above its chat, in place of the widget's generic error */
function renderErrors() {
  for (const l of LANES) {
    const why = laneFailure(seen[l.key] && seen[l.key].view);
    el.err[l.key].textContent = why ? `${l.label}: no answer, ${why}.` : "";
    el.err[l.key].hidden = !why;
    el.lane[l.key].classList.toggle("is-failed", Boolean(why));
  }
}

/* ── The bar: what the numbers are, and whether Run can run ────── */

function renderCheck() {
  const c = state.check || { phase: "ready", text: "" };
  el.check.textContent = c.text;
  el.check.dataset.phase = c.phase;
  renderButton();
}

function canRun() {
  return !state.running && !(state.check && state.check.phase === "unavailable");
}

function renderButton() {
  el.run.disabled = !canRun();
  el.run.textContent = state.running ? "Running…" : "Run";
  for (const b of el.chips.querySelectorAll("button")) b.disabled = !canRun();
}

/** one chip per starter, in two groups: where prefetch fits, and where it won't help */
function renderChips() {
  for (const fit of ["good", "poor"]) {
    const box = el.chips.querySelector(`[data-fit="${fit}"] .chips`);
    box.replaceChildren(...DEMO.starters.filter((s) => s.fit === fit).map((s) => {
      const b = cell("button", s.text, "chip");
      b.type = "button";
      b.addEventListener("click", () => { el.ask.value = s.text; run(s.text); });
      return b;
    }));
  }
}

/* ── The lanes ─────────────────────────────────────────────────── */

function mount(variants) {
  const searchClient = CFG.appId && CFG.searchApiKey ? liteClient(CFG.appId, CFG.searchApiKey) : null;
  for (const l of LANES) {
    lanes[l.key] = mountLane(el.lane[l.key], {
      label: l.label, title: l.label, cfg: CFG, variants, searchClient, initialToggles: l.toggles, fixture: false, locked: true,
      onView: (report) => { seen[l.key] = report; scheduleScore(); },
    });
  }
}

/** a fresh conversation in both lanes, then the question to both at the same moment */
async function run(text) {
  const q = questionOf(text);
  if (!q || !canRun()) return;
  state.running = true;
  renderButton();
  for (const l of LANES) el.lane[l.key].parentElement.classList.remove("is-full");
  // a click before the lanes are up waits for them, rather than being dropped
  const off = () => Boolean(state.check && state.check.phase === "unavailable");
  const up = await until(() => off() || LANES.every((l) => lanes[l.key] && lanes[l.key].ready()), 15000);
  if (off()) { state.running = false; renderButton(); return; }
  if (up) for (const l of LANES) lanes[l.key].clear();
  const fresh = up && await until(() => LANES.every((l) => lanes[l.key].ready() && !(seen[l.key] && seen[l.key].view)), 15000);
  if (!fresh) {
    state.check = { phase: "unavailable", text: "A lane did not load. Reload the page to try again." };
  } else {
    const before = { a: seen.a ? seen.a.seq : 0, b: seen.b ? seen.b.seq : 0 };
    const sent = LANES.map((l) => {
      liveSince[l.key] = performance.now();
      return lanes[l.key].send(q);
    });
    if (sent.some((ok) => !ok)) {
      state.running = false;
      state.check = { phase: "retry", text: "A lane did not take the question. Reload the page to try again." };
      renderCheck();
      return;
    }
    const settled = await until(() => LANES.every((l) => seen[l.key] && seen[l.key].seq > before[l.key] && terminal(seen[l.key])), RUN_TIMEOUT_MS);
    // a lane still streaming when the wait runs out is said, never left on "Running…"
    state.check = (!settled && stillRunning(seen, LANES, RUN_TIMEOUT_MS / 1000)) || afterRun(seen, LANES);
  }
  state.running = false;
  renderCheck();
  scheduleScore();
}

async function main() {
  el.ask.placeholder = DEMO.placeholder;
  mountPhone();
  renderChips();
  el.form.addEventListener("submit", (e) => { e.preventDefault(); run(el.ask.value); });
  if (window.Mic) window.Mic.attach(el.ask, { onFinal: (t) => run(t) });
  renderCheck();
  scheduleScore();
  // variants.json is main-demo's local map: it only stands in for mainDemo
  const local = blockName === "mainDemo" && !mainDemo.variants ? await localVariants() : null;
  // a page with its own agents must never answer on another demo's default agent
  const ownBlock = DEMO.blocks[0] === "prefetchDemo" || blockName === DEMO.blocks[0];
  state.ready = ownBlock ? liveReadiness(mainDemo, local)
    : { ok: false, why: `Live unavailable: this build has no ${DEMO.blocks[0]} block.` };
  if (!state.ready.ok) {
    state.check = { phase: "unavailable", text: state.ready.why };
    renderCheck();
    el.lanes.hidden = true;
    el.tabs.hidden = true;
    return;
  }
  mount(state.ready.variants);
  // a Run pressed before this script loaded: the page's inline handler kept it
  if (el.form.dataset.early) run(el.ask.value);
}

main();
