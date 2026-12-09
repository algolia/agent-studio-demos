/* ───────────────────────────────────────────────────────────────
   app.js — the page around one agent, one conversation.

   The lane itself is lane.js: an InstantSearch Chat bound to one agent
   variant, plus the request timeline. This file decides whether that lane
   talks to a live backend or replays the recorded fixture, and it owns the
   page's starter questions, its mode note, and the preview's first turn.
   ─────────────────────────────────────────────────────────────── */

import { liteClient } from "algoliasearch/lite";
import { mountLane } from "./lane.js";
import { BASE_TOGGLES, configKey, configVariants, demoHost } from "./configs.mjs";

const root = window.DEMO_CONFIG || {};
const CFG = { indexName: "products", ...(root.mainDemo || {}) };
// mainDemo.host, else production in mainDemo.region, else a local backend
CFG.host = demoHost(root.mainDemo);

const $ = (id) => document.getElementById(id);
const el = { lane: $("lane-a"), chips: $("chips"), note: $("mode-note") };
const params = new URLSearchParams(location.search);

const PREVIEW_NOTE = "Preview mode: a recorded conversation, so this page works without a local backend.";
const LIVE_NOTE = "Live agent, searching your index.";

/* check-copy: off */
// Each one is a real prompt for the products index. The last two carry a
// constraint; as a raw sentence they find almost nothing, which is where
// prefetch can lose to the model's own search.
const STARTERS = [
  "A portable bluetooth speaker for the beach",
  "A fitness tracker with a heart rate monitor",
  "Noise cancelling headphones for long flights",
  "Compare three wireless headphones under $100",
  "A video game for a 10 year old, under $30",
];
/* check-copy: on */

async function backendUp() {
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), 2500);
  try {
    const res = await fetch(`${CFG.host}/status`, { signal: ctl.signal });
    return res.ok;
  } catch (_) {
    return false;
  } finally {
    clearTimeout(timer);
  }
}

/** the deploy's map from config.js first; variants.json is the local run's */
async function loadVariants() {
  const fromConfig = configVariants(CFG);
  if (fromConfig) return fromConfig;
  try {
    const res = await fetch("variants.json", { cache: "no-store" });
    if (!res.ok) return {};
    const j = await res.json();
    return (j && j.variants) || {};
  } catch (_) {
    return {};
  }
}

/**
 * Preview mode: every toggle combination resolves, so the switches never
 * strand the visitor on a missing agent. The recorded stream itself only
 * changes with prefetch; the note says the rest apply to a live agent.
 */
function fixtureVariants() {
  const out = {};
  for (let bits = 0; bits < 16; bits++) {
    const toggles = {
      prefetch: Boolean(bits & 1), memory: Boolean(bits & 2),
      guardrails: Boolean(bits & 4), suggestions: Boolean(bits & 8),
    };
    out[configKey(toggles)] = { agentId: "fixture", name: "Shopping assistant", model: "preview" };
  }
  return out;
}

function renderChips(ask) {
  el.chips.replaceChildren();
  for (const starter of STARTERS) {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "chip";
    button.textContent = starter;
    button.addEventListener("click", () => ask(starter));
    el.chips.append(button);
  }
}

async function main() {
  const forced = params.get("fixture") === "1";
  const up = forced ? false : await backendUp();

  let fixture = true;
  let variants = fixtureVariants();
  if (up) {
    const liveVariants = await loadVariants();
    if (Object.keys(liveVariants).length && CFG.agentStudioApiKey) {
      fixture = false;
      variants = liveVariants;
    }
  }

  const searchClient = !fixture && CFG.appId && CFG.searchApiKey ? liteClient(CFG.appId, CFG.searchApiKey) : null;

  el.note.textContent = fixture ? PREVIEW_NOTE : LIVE_NOTE;
  el.note.dataset.mode = fixture ? "preview" : "live";

  const lane = mountLane(el.lane, {
    label: "Agent",
    title: "Shopping assistant",
    cfg: CFG, variants, searchClient,
    initialToggles: BASE_TOGGLES,
    fixture,
    friendlyMissing: true,
    simpleConfig: true,
  });

  let asked = false;
  const ask = (text) => {
    const q = String(text || "").trim();
    if (!q) return;
    if (lane.send(q)) asked = true;
  };
  renderChips(ask);

  // Preview: play the recorded turn on arrival, so the page lands on a real
  // answer with product cards. A visitor's own click cancels the autoplay.
  if (fixture) playPreview(lane, () => asked);
}

/** send the first starter once the widget is mounted; stop if the visitor asks first */
function playPreview(lane, wasAsked) {
  const started = performance.now();
  const tick = () => {
    if (wasAsked()) return;
    if (lane.ready()) {
      if (lane.send(STARTERS[0])) return;
    }
    if (performance.now() - started > 10000) return;
    setTimeout(tick, 200);
  };
  setTimeout(tick, 500);
}

main();
