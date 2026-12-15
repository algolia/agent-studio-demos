/* tools/prefetch-beta-migrate.mjs: reading a stored POC block, the Beta target it maps to,
   the config body the PATCH sends, and the warnings the plan carries. */

"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const { pathToFileURL } = require("node:url");

const ROOT = path.join(__dirname, "..");
const load = () => import(pathToFileURL(path.join(ROOT, "tools", "prefetch-beta-migrate.mjs")).href);

const tools = (lists) => lists.map((indices) => ({ type: "algolia_search_index", indices }));

test("a stored value is read from either key, and only a block with a mode counts as Beta", async () => {
  const m = await load();
  assert.equal(m.prefetchEntry({ search_prefetch: false }), false);
  assert.equal(m.prefetchEntry({ searchPrefetch: { mode: "off" } }).mode, "off");
  assert.equal(m.prefetchEntry({ apiKey: "x" }), undefined);
  assert.equal(m.isLegacy(true), true);
  assert.equal(m.isLegacy({ enabled: true, hitsPerPage: 5 }), true);
  assert.equal(m.isLegacy({ mode: "first_n_turns", turnCount: 1 }), false);
  assert.equal(m.isLegacy(undefined), false);
});

test("a POC block is on unless it says otherwise or its timeout is 0", async () => {
  const m = await load();
  assert.equal(m.isEnabled(true), true);
  assert.equal(m.isEnabled({ hitsPerPage: 5 }), true);
  assert.equal(m.isEnabled({ enabled: false }), false);
  assert.equal(m.isEnabled({ timeoutMs: 0 }), false);
  assert.equal(m.isEnabled({ mode: "off" }), false);
});

test("the target is first_n_turns with the rollout's turn count, off kept off", async () => {
  const m = await load();
  assert.deepEqual(m.targetFor(true), { mode: "first_n_turns", turnCount: 1 });
  assert.deepEqual(m.targetFor({ enabled: true }, { turnCount: 3 }), { mode: "first_n_turns", turnCount: 3 });
  assert.deepEqual(m.targetFor(false), { mode: "off" });
  assert.deepEqual(m.targetFor({ enabled: false, indexName: "albums" }), { mode: "off", indexName: "albums" });
  assert.deepEqual(m.targetFor(true, { indexName: "albums" }), { mode: "first_n_turns", turnCount: 1, indexName: "albums" });
});

test("the PATCH body is the whole config, one prefetch key, other keys untouched", async () => {
  const m = await load();
  const stored = { config: { enableAlgoliaMcp: true, search_prefetch: { enabled: true, hitsPerPage: 20 }, tools: [] } };
  const body = m.migrationBody(stored, { mode: "first_n_turns", turnCount: 1 });
  assert.deepEqual(body, { enableAlgoliaMcp: true, tools: [], searchPrefetch: { mode: "first_n_turns", turnCount: 1 } });
  assert.equal("search_prefetch" in body, false);
});

test("agent tool indices are gathered once each; POC-only knobs are named as dropped", async () => {
  const m = await load();
  assert.deepEqual(m.searchIndices(tools([["a", "b"], ["b"]])), ["a", "b"]);
  assert.deepEqual(m.searchIndices([{ type: "other", indices: ["x"] }]), []);
  assert.deepEqual(m.droppedKnobs({ searchParameters: { restrictSearchableAttributes: ["title"], hitsPerPage: 5 } }),
    ["restrictSearchableAttributes", "hitsPerPage"]);
  assert.deepEqual(m.droppedKnobs(true), []);
});

test("a plan skips what is off or already Beta, and warns where the runtime would skip", async () => {
  const m = await load();
  assert.match(m.plan({ config: { tools: [] } }).skip, /no prefetch/);
  assert.match(m.plan({ config: { search_prefetch: { mode: "off" }, tools: tools([["albums"]]) } }).skip, /already Beta/);

  const single = m.plan({ config: { search_prefetch: true }, tools: tools([["albums"]]) });
  assert.deepEqual(single.target, { mode: "first_n_turns", turnCount: 1 });
  assert.deepEqual(single.warnings, []);

  const several = m.plan({ config: { search_prefetch: true, tools: tools([["albums"], ["artists"]]) } });
  assert.match(several.warnings.join(" "), /2 indices/);

  const none = m.plan({ config: { search_prefetch: { enabled: true }, tools: [] } });
  assert.match(none.warnings.join(" "), /no algolia_search_index/);
  assert.deepEqual(none.target, { mode: "first_n_turns", turnCount: 1 });

  const foreign = m.plan({ config: { search_prefetch: { enabled: true, indexName: "gone" }, tools: tools([["albums"]]) } });
  assert.match(foreign.warnings.join(" "), /not an agent tool index/);

  const restricted = m.plan({
    config: {
      search_prefetch: { enabled: true, searchParameters: { restrictSearchableAttributes: ["title"] } },
      tools: tools([["albums"]]),
    },
  });
  assert.match(restricted.warnings.join(" "), /restrictSearchableAttributes/);
});
