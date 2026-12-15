#!/usr/bin/env node
/* Move DEMO_/EVAL_ agents from the POC `searchPrefetch` block to the Search Prefetch Beta config.

     node tools/prefetch-beta-migrate.mjs --region eu --app TDNMRH8LS3 --key-file /path/to/edit.key
     node tools/prefetch-beta-migrate.mjs --region eu --app TDNMRH8LS3 --key-file /path/to/edit.key --apply

   `--key-file` keeps the key out of argv and out of the environment (APP_ID/ADMIN_KEY still work).
   `--key-stdin` reads it from standard input, for `op read op://… | node …`. Agents outside the demo
   prefixes (e.g. "HackerNews Prod") are written only when named with `--include "exact name"`.

   The Beta schema is {mode, turnCount?, indexName?} (conversational-ai PR #2153). The POC block is
   invalid there and reads as off, and a `{"mode":"off"}` written to the POC build reads as ON — so
   run this only after the deploy that ships the Beta schema, with `search_prefetch_beta_enabled`
   on for the app; an enabled mode is a 422 before the flag is.
   A POC `conversationWindow` counts the user turns concatenated into one query, not how many turns
   prefetch; it is not carried over. `turnCount` defaults to 1, the value the Beta rollout asks for.
   Read-only unless --apply. A write is one PATCH of the full config (the PATCH replaces config),
   then a read-back check. Never prints keys.
*/

import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { client, hostForRegion, isDemoName, listAgents } from "./main-demo-provision.mjs";

const OFF = "off";
const FIRST_N = "first_n_turns";
const TOOL_TYPE = "algolia_search_index";

/** the stored prefetch value, whichever key the backend wrote */
export function prefetchEntry(config) {
  if (!config || typeof config !== "object") return undefined;
  if ("search_prefetch" in config) return config.search_prefetch;
  if ("searchPrefetch" in config) return config.searchPrefetch;
  return undefined;
}

/** a stored value the Beta schema does not accept: bool, or a block without `mode` */
export function isLegacy(value) {
  if (value === true || value === false) return true;
  return Boolean(value) && typeof value === "object" && !("mode" in value);
}

export function isEnabled(value) {
  if (value === true) return true;
  if (!value || typeof value !== "object") return false;
  if ("mode" in value) return value.mode !== OFF;
  return value.enabled !== false && value.timeoutMs !== 0;
}

export function searchIndices(tools) {
  const out = [];
  for (const t of Array.isArray(tools) ? tools : []) {
    if (t && t.type === TOOL_TYPE && Array.isArray(t.indices)) out.push(...t.indices.filter(Boolean));
  }
  return [...new Set(out)];
}

/** the POC-only search knobs the Beta schema has no home for */
export function droppedKnobs(value) {
  if (!value || typeof value !== "object") return [];
  const p = value.searchParameters || {};
  return Object.keys(p).filter((k) => p[k] !== undefined && p[k] !== null);
}

export function targetFor(value, { turnCount = 1, indexName } = {}) {
  const idx = indexName ?? (value && typeof value === "object" ? value.indexName : undefined);
  if (!isEnabled(value)) return idx ? { mode: OFF, indexName: idx } : { mode: OFF };
  const out = { mode: FIRST_N, turnCount };
  if (idx) out.indexName = idx;
  return out;
}

export function migrationBody(stored, target) {
  const cfg = { ...((stored && stored.config) || {}) };
  delete cfg.search_prefetch;
  delete cfg.searchPrefetch;
  return { ...cfg, searchPrefetch: target };
}

/** off this machine: only DEMO_…/EVAL_… agents are written, plus names passed with --include */
export function demoFence(call, { include = [] } = {}) {
  const extra = new Set(include);
  const allowed = (name) => isDemoName(name) || extra.has(String(name));
  const owned = new Map();
  const guarded = async (method, p, body) => {
    if (method !== "GET") {
      const route = p.split("?")[0];
      if (method === "POST" && route === "/1/agents") {
        if (!allowed(body && body.name)) throw new Error(`refused: a new agent must be DEMO_…/EVAL_… or --include'd, not ${body && body.name}`);
      } else {
        const id = (route.match(/^\/1\/agents\/([^/]+)/) || [])[1];
        if (!id || !owned.has(id)) throw new Error(`refused: ${method} ${route} is not a listed agent`);
      }
    }
    return call(method, p, body);
  };
  guarded.own = (agent) => { if (agent && agent.id && allowed(agent.name)) owned.set(agent.id, agent.name); };
  return guarded;
}

function same(a, b) {
  const pick = (v) => JSON.stringify(v && typeof v === "object"
    ? Object.fromEntries(Object.keys(v).sort().map((k) => [k, v[k]]))
    : v);
  return pick(a) === pick(b);
}

export function plan(stored, { turnCount } = {}) {
  const entry = prefetchEntry((stored && stored.config) || {});
  if (entry === undefined) return { skip: "no prefetch config (already off)" };
  if (!isLegacy(entry)) return { skip: `already Beta (${entry.mode})` };
  // the wire hoists tools to the agent; the config row holds them too on older payloads
  const indices = searchIndices((stored && stored.tools) || (stored && stored.config && stored.config.tools) || []);
  const named = entry && typeof entry === "object" ? entry.indexName : undefined;
  const target = targetFor(entry, { turnCount, indexName: named });
  const warnings = [];
  if (!indices.length) warnings.push(`no ${TOOL_TYPE} tool: prefetch has no index to search`);
  if (indices.length > 1 && !target.indexName) warnings.push(`${indices.length} indices (${indices.join(", ")}): set indexName or the runtime skips`);
  if (named && !indices.includes(named)) warnings.push(`indexName ${named} is not an agent tool index; the save is a 422`);
  for (const k of droppedKnobs(entry)) warnings.push(`drops searchParameters.${k}: move it to the search tool or the index`);
  return { entry, target, indices, warnings };
}

function parseArgs(argv) {
  const out = { region: "", app: "", keyFile: "", keyStdin: false, apply: false, names: [], include: [], turnCount: 1 };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--region") out.region = String(argv[++i] || "").toLowerCase();
    else if (a === "--app") out.app = String(argv[++i] || "");
    else if (a === "--key-file") out.keyFile = path.resolve(String(argv[++i] || ""));
    else if (a === "--key-stdin") out.keyStdin = true;
    else if (a === "--apply") out.apply = true;
    else if (a === "--names") out.names = String(argv[++i] || "").split(",").map((s) => s.trim()).filter(Boolean);
    else if (a === "--include") out.include = String(argv[++i] || "").split(",").map((s) => s.trim()).filter(Boolean);
    else if (a === "--turn-count") out.turnCount = Number(argv[++i]);
    else throw new Error(`unknown argument: ${a}`);
  }
  if (!out.region) throw new Error("pass --region eu or us");
  if (!Number.isInteger(out.turnCount) || out.turnCount < 1) throw new Error("--turn-count is a whole number > 0");
  return out;
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const log = (...a) => console.error(...a);
  const appId = args.app || process.env.APP_ID || "";
  const key = args.keyStdin
    ? readFileSync(0, "utf8").trim()
    : args.keyFile ? readFileSync(args.keyFile, "utf8").trim() : process.env.ADMIN_KEY || "";
  if (!appId || !key) throw new Error("pass --app and --key-file or --key-stdin (or APP_ID/ADMIN_KEY); the key needs editSettings");
  const { host } = await hostForRegion(args.region, (h) => client({ host: h, appId, key }));
  const call = demoFence(client({ host, appId, key }), { include: args.include });
  log(`host ${host} · app ${appId.slice(0, 3)}… · ${args.apply ? "APPLY" : "dry run"}${args.include.length ? ` · include ${args.include.join(", ")}` : ""}`);

  const listed = (await listAgents(call)).filter((a) => isDemoName(a.name) || args.include.includes(a.name));
  const wanted = args.names.length ? listed.filter((a) => args.names.includes(a.name)) : listed;
  for (const a of wanted) call.own(a);
  if (args.names.length) {
    for (const n of args.names) if (!wanted.some((a) => a.name === n)) log(`missing ${n}`);
  }

  let changed = 0;
  let failed = 0;
  for (const row of wanted) {
    const stored = await call("GET", `/1/agents/${row.id}`);
    const p = plan(stored, { turnCount: args.turnCount });
    if (p.skip) { log(`keep   ${row.name}  ${row.id}  (${p.skip})`); continue; }
    const from = p.entry === true ? "on" : p.entry === false ? "off" : `${isEnabled(p.entry) ? "on" : "off"}(poc)`;
    const to = p.target.mode === OFF ? "off" : `${FIRST_N} ${p.target.turnCount}`;
    log(`${args.apply ? "patch " : "would "} ${row.name}  ${row.id}  ${from} → ${to}${p.target.indexName ? ` · ${p.target.indexName}` : ""}`);
    for (const w of p.warnings) log(`       warn: ${w}`);
    if (!args.apply) continue;
    try {
      await call("PATCH", `/1/agents/${row.id}`, migrationBody(stored, p.target));
      const after = prefetchEntry((await call("GET", `/1/agents/${row.id}`)).config);
      if (!same(after, p.target)) throw new Error(`read back ${JSON.stringify(after)}, wanted ${JSON.stringify(p.target)}`);
      changed += 1;
      log(`       ok · read back ${JSON.stringify(after)}`);
    } catch (err) {
      failed += 1;
      const hint = err.status === 422 ? " (is search_prefetch_beta_enabled on for the app?)" : "";
      log(`       FAIL ${err.message}${hint}`);
    }
  }
  log(`${args.apply ? `patched ${changed}` : `planned ${wanted.length}`}${failed ? ` · ${failed} failed` : ""}`);
  if (failed) process.exitCode = 1;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((err) => {
    console.error(`prefetch-beta-migrate: ${err.message}`);
    process.exitCode = 1;
  });
}
