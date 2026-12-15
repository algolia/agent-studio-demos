#!/usr/bin/env node
/* End-to-end check of the demo fleet's Search Prefetch: one completion per agent, and the
   `data-search_prefetch` part must be there exactly when the agent's config says prefetch is on.

     vault read -field=secret …/shared/apps/TDNMRH8LS3/indexing_key | node tools/prefetch-smoke.mjs --region eu --app TDNMRH8LS3 --key-stdin

   Reads the config to know the expectation, so it works before and after the Beta migration
   (legacy bool/block or `{"mode": …}`). Also checks `?searchPrefetch=false` skips the part on one
   enabled agent. Read-only: it sends completions, nothing else. Never prints the key.
*/

import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { client, hostForRegion, isDemoName, listAgents } from "./main-demo-provision.mjs";
import { prefetchEntry, searchIndices, isEnabled } from "./prefetch-beta-migrate.mjs";

/** a question the index can answer, so the model has a reason to search */
const QUERY = {
  thousand_albums: "albums like Demon Days by Gorillaz",
  esci_products_us: "wireless headphones for running",
  bank_faq: "what is a savings account",
};

function parseArgs(argv) {
  const out = { region: "", app: "", keyFile: "", keyStdin: false, query: "", names: [], optOut: true };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--region") out.region = String(argv[++i] || "").toLowerCase();
    else if (a === "--app") out.app = String(argv[++i] || "");
    else if (a === "--key-file") out.keyFile = path.resolve(String(argv[++i] || ""));
    else if (a === "--key-stdin") out.keyStdin = true;
    else if (a === "--query") out.query = String(argv[++i] || "");
    else if (a === "--origin") out.origin = String(argv[++i] || "");
    else if (a === "--names") out.names = String(argv[++i] || "").split(",").map((s) => s.trim()).filter(Boolean);
    else if (a === "--no-opt-out") out.optOut = false;
    else throw new Error(`unknown argument: ${a}`);
  }
  if (!out.region) throw new Error("pass --region eu or us");
  return out;
}

/** the prefetch part of a v5 SSE body, or null */
export function prefetchPart(text) {
  const line = String(text || "").split("\n").find((l) => l.includes("data-search_prefetch"));
  if (!line) return null;
  const decision = (line.match(/"decision":\s*"([^"]+)"/) || [])[1] || null;
  const toolCallId = (line.match(/"toolCallId":\s*"(prefetch_[^"]+)"/) || [])[1] || null;
  const index = (line.match(/"index":\s*"([^"]+)"/) || [])[1] || null;
  const latencyMs = (line.match(/"latencyMs":\s*([0-9.]+)/) || [])[1];
  const nbHits = (line.match(/"nbHits":\s*([0-9]+)/) || [])[1];
  return { decision, toolCallId, index, latencyMs: latencyMs ? Number(latencyMs) : null, nbHits: nbHits ? Number(nbHits) : null };
}

/* the stream is SSE, not JSON: read it as text with the same headers the client sends */
async function complete({ host, appId, key, origin }, agentId, query, { optOut = false } = {}) {
  const q = new URLSearchParams({ compatibilityMode: "ai-sdk-5", enableAlgoliaMcp: "true" });
  if (optOut) q.set("searchPrefetch", "false");
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), 120000);
  try {
    const res = await fetch(`${host}/1/agents/${agentId}/completions?${q}`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-algolia-application-id": appId,
        "x-algolia-api-key": key,
        "user-agent": "prefetch-smoke",
        ...(origin ? { origin } : {}),
      },
      body: JSON.stringify({ messages: [{ role: "user", parts: [{ type: "text", text: query }] }] }),
      signal: ctl.signal,
    });
    const text = await res.text();
    if (!res.ok) return { ok: false, error: `POST /completions → ${res.status} ${text.slice(0, 160)}` };
    return { ok: true, text };
  } catch (err) {
    return { ok: false, error: err.message };
  } finally {
    clearTimeout(timer);
  }
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const log = (...a) => console.error(...a);
  const appId = args.app || process.env.APP_ID || "";
  const key = args.keyStdin
    ? readFileSync(0, "utf8").trim()
    : args.keyFile ? readFileSync(args.keyFile, "utf8").trim() : process.env.ADMIN_KEY || "";
  if (!appId || !key) throw new Error("pass --app and --key-file or --key-stdin (or APP_ID/ADMIN_KEY)");
  const { host } = await hostForRegion(args.region, (h) => client({ host: h, appId, key }));
  const call = client({ host, appId, key });
  log(`host ${host} · app ${appId.slice(0, 3)}… · ${args.names.length ? args.names.length + " named" : "all DEMO_ agents"}`);
  if (args.origin) log("note: fetch treats Origin as a forbidden header and may drop it; a 403 here is the origin gate, re-run with curl -K - sending the Origin header itself");

  let mismatched = 0;
  let checked = 0;
  const listed = await listAgents(call);
  const wanted = args.names.length ? listed.filter((a) => args.names.includes(a.name)) : listed.filter((a) => isDemoName(a.name));
  for (const row of wanted) {
    const stored = await call("GET", `/1/agents/${row.id}`);
    const indices = searchIndices(stored.tools || (stored.config && stored.config.tools) || []);
    if (!indices.length) { log(`skip   ${row.name}  no search index`); continue; }
    const entry = prefetchEntry(stored.config || {});
    const expected = entry === undefined ? false : isEnabled(entry);
    const query = args.query || QUERY[indices[0]] || "a popular product";
    const r = await complete({ host, appId, key, origin: args.origin }, row.id, query);
    checked += 1;
    if (!r.ok) { mismatched += 1; log(`FAIL   ${row.name}  ${r.error}`); continue; }
    const part = prefetchPart(r.text);
    // a skipped run still emits the part with a skip decision: only an injecting part counts as on
    const injected = Boolean(part) && part.decision && !part.decision.startsWith("skipped");
    const verdict = injected === expected ? "ok    " : "FAIL  ";
    if (verdict.startsWith("FAIL")) mismatched += 1;
    log(`${verdict} ${row.name}  expected ${expected ? "on " : "off"}  got ${part ? `${part.decision} ${part.nbHits} hits ${part.latencyMs}ms ${part.index}` : "no part"}`);
    if (part && (!part.toolCallId || !part.decision)) { mismatched += 1; log(`       FAIL no prefetch_ call id or decision: ${JSON.stringify(part)}`); }
    if (args.optOut && expected) {
      // a different question: the same one may replay the cached response, part included
      const off = await complete({ host, appId, key, origin: args.origin }, row.id, `${query} in black`, { optOut: true });
      const offPart = off.ok ? prefetchPart(off.text) : null;
      const skip = !offPart || !offPart.decision || offPart.decision.startsWith("skipped");
      if (!skip) mismatched += 1;
      log(`       ?searchPrefetch=false ${skip ? "skips" : "STILL PREFETCHES"}`);
    }
  }
  log(`${checked} agents checked · ${mismatched ? mismatched + " mismatch(es)" : "all match the config"}`);
  if (mismatched) process.exitCode = 1;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((err) => {
    console.error(`prefetch-smoke: ${err.message}`);
    process.exitCode = 1;
  });
}
