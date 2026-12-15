#!/usr/bin/env node
/* Paired A/B on one index, answering one question: what does the Search Prefetch Beta migration
   cost on this index — drop the POC's searchParameters or keep them?

   Arm A is the Beta reality: the bare latest-message query, the tool's own defaults.
   Arm B replays the agent's stored POC searchParameters (restrict to title, naturalLanguages,
   removeWordsIfNoResults — the exact keys the Beta schema drops).
   Each query is built from a real record's title (pasted whole, or a 4-word middle window the way
   a user recalls it), the same query runs both arms, and the target record's objectID in the top 7
   is the hit. Discordant pairs carry the verdict: McNemar, paired by construction.

     vault read -field=secret …/indexing_key | node tools/title-restriction-ab.mjs \
       --app UJ5WYC0L7X --index Item_dev --key-stdin

   Reads only. n = sample × query kinds; a small cell is descriptive, say so.
*/

import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const TOP = 7;

function parseArgs(argv) {
  const out = { app: "", index: "", titleField: "title", keyStdin: false, keyFile: "", sample: 40, poc: null, pocFile: "", host: "" };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--app") out.app = String(argv[++i] || "");
    else if (a === "--index") out.index = String(argv[++i] || "");
    else if (a === "--title-field") out.titleField = String(argv[++i] || "title");
    else if (a === "--key-stdin") out.keyStdin = true;
    else if (a === "--key-file") out.keyFile = path.resolve(String(argv[++i] || ""));
    else if (a === "--sample") out.sample = Number(argv[++i]);
    else if (a === "--poc-file") out.pocFile = path.resolve(String(argv[++i] || ""));
    else if (a === "--host") out.host = String(argv[++i] || "");
    else throw new Error(`unknown argument: ${a}`);
  }
  if (!out.app || !out.index) throw new Error("--app and --index are required");
  if (!Number.isInteger(out.sample) || out.sample < 10) throw new Error("--sample is a whole number ≥ 10");
  return out;
}

async function query({ host, appId, key }, index, params) {
  const res = await fetch(`https://${host}/1/indexes/${encodeURIComponent(index)}/query`, {
    method: "POST",
    headers: { "content-type": "application/json", "x-algolia-application-id": appId, "x-algolia-api-key": key, "user-agent": "title-restriction-ab" },
    body: JSON.stringify(params),
  });
  const text = await res.text();
  if (!res.ok) throw new Error(`query ${index} → ${res.status} ${text.slice(0, 140)}`);
  return JSON.parse(text);
}

/** deterministic 4-word window starting at word 2 — a user recalls the middle, not the first word */
export function windowWords(title, size = 4) {
  const words = String(title).split(/\s+/).filter(Boolean);
  if (words.length <= size + 1) return words.join(" ");
  return words.slice(1, 1 + size).join(" ");
}

/** McNemar on discordant pairs: z = (b − c) / sqrt(b + c); |z| ≥ 1.96 is p < .05 */
export function mcNemar(armBOnly, armAOnly) {
  const n = armAOnly + armBOnly;
  if (!n) return { z: 0, verdict: "no discordant pairs" };
  const z = (armBOnly - armAOnly) / Math.sqrt(n);
  return { z: Number(z.toFixed(2)), verdict: Math.abs(z) >= 1.96 ? "significant (p<.05)" : "not significant" };
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const log = (...a) => console.error(...a);
  const key = args.keyStdin ? readFileSync(0, "utf8").trim() : args.keyFile ? readFileSync(args.keyFile, "utf8").trim() : "";
  if (!key) throw new Error("pipe the search key: --key-stdin");
  if (!args.pocFile) throw new Error("--poc-file is the JSON holding the agent's stored searchParameters (the arm-B params)");
  const poc = JSON.parse(readFileSync(args.pocFile, "utf8"));
  const host = args.host || `${args.app}-dsn.algolia.net`;
  const call = (params) => query({ host, appId: args.app, key }, args.index, params);

  // half popular (page 1 of the empty query), half from the last 90 days: two search habits
  const half = Math.floor(args.sample / 2);
  const popular = (await call({ query: "", hitsPerPage: 1000 })).hits.filter((h) => h && h[args.titleField]);
  const recent90 = (await call({
    query: "", hitsPerPage: 1000,
    facetFilters: ["_tags:story"],
    numericFilters: [`created_at_i > ${Math.floor(Date.now() / 1000) - 90 * 86400}`],
  })).hits.filter((h) => h && h[args.titleField]);
  const rows = [
    ...popular.slice(0, half).map((h) => ({ id: String(h.objectID), title: String(h[args.titleField]), stratum: "popular" })),
    ...recent90.slice(0, args.sample - Math.min(half, popular.length)).map((h) => ({ id: String(h.objectID), title: String(h[args.titleField]), stratum: "recent" })),
  ];
  log(`index ${args.index} · arms: A bare (Beta) vs B POC params ${JSON.stringify(Object.keys(poc))} · sample ${rows.length} (${rows.filter((r) => r.stratum === "popular").length} popular + ${rows.filter((r) => r.stratum === "recent").length} recent)`);

  const tally = {};
  const bump = (k) => (tally[k] ||= { a: 0, b: 0, aOnly: 0, bOnly: 0, n: 0 });
  const misses = [];
  for (const row of rows) {
    for (const kind of ["full", "window"]) {
      const text = kind === "full" ? row.title : windowWords(row.title);
      if (!text.trim()) continue;
      const idsA = (await call({ query: text, hitsPerPage: 10 })).hits.slice(0, TOP).map((h) => String(h.objectID));
      await sleep(40);
      const raw = await call({ query: text, hitsPerPage: 10, ...poc });
      const idsB = raw.hits.slice(0, TOP).map((h) => String(h.objectID));
      for (const k of ["all", row.stratum, kind]) {
        const t = bump(k);
        const hitA = idsA.includes(row.id);
        const hitB = idsB.includes(row.id);
        t.n += 1;
        if (hitA) t.a += 1;
        if (hitB) t.b += 1;
        if (hitA && !hitB) t.aOnly += 1;
        if (hitB && !hitA) {
          t.bOnly += 1;
          if (misses.length < 6) misses.push(`  A misses, B finds: "${text}" → [${row.title.slice(0, 64)}]`);
        } else if (hitA && !hitB && misses.length < 10) {
          misses.push(`  B misses, A finds: "${text}" → [${row.title.slice(0, 64)}]`);
        }
      }
      await sleep(40);
    }
  }

  const pct = (x, n) => `${((100 * x) / Math.max(n, 1)).toFixed(1)}%`;
  for (const k of ["all", "popular", "recent", "full", "window"]) {
    const t = tally[k];
    if (!t) continue;
    log(`[${k.padEnd(7)}] n=${String(t.n).padEnd(4)} bare top-${TOP} ${pct(t.a, t.n).padStart(6)}  POC top-${TOP} ${pct(t.b, t.n).padStart(6)}  bare-only ${t.aOnly}  POC-only ${t.bOnly}  McNemar ${JSON.stringify(mcNemar(t.bOnly, t.aOnly))}`);
  }
  for (const line of misses) log(line);
  console.log(JSON.stringify({ app: args.app, index: args.index, top: TOP, poc, cells: tally }));
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((err) => {
    console.error(`title-restriction-ab: ${err.message}`);
    process.exitCode = 1;
  });
}
