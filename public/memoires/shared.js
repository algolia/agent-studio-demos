// ==================== MÉMOIRES: HELPERS AND REPLAYED SCENARIOS ====================
// The page runs live when shared/config.js carries a `memoires` block. Without
// one it replays the three scenarios below: scripted answers, labelled as such,
// never passed off as a model run.

(function (global) {
    "use strict";

    function escapeHtml(text) {
        const div = document.createElement("div");
        div.textContent = text === undefined || text === null ? "" : String(text);
        return div.innerHTML;
    }

    /* check-copy: off */
    const SCENARIOS = [
        {
            label: "Coffee",
            setup: "Two weeks ago you told the assistant: “I drink oat-milk flat whites, never dark roast, and I cap coffee at $20 a month.”",
            memories: [
                "Drinks oat-milk flat whites",
                "Avoids dark roast",
                "Coffee budget is $20 a month",
            ],
            question: "Recommend a coffee subscription for me.",
            activeQuery: "coffee preferences",
            preflightQueries: ["coffee taste", "coffee budget"],
            answers: {
                none: "Popular subscriptions include Trade, Blue Bottle and Atlas Coffee Club. Tell me your roast preference, budget and whether you drink milk, and I can narrow it down.",
                active: "Given your oat-milk flat whites and $20 cap, I would start with Trade's medium-roast 12 oz plan. It is nutty and chocolatey, works well with oat milk, and stays inside your budget. Skip the dark-roast tiers.",
                auto: "Trade's medium-roast 12 oz plan fits: $18 a month, nutty enough for oat-milk flat whites, and no dark roast. I would start there.",
            },
            deltas: {
                none: "A generic list. It asks for preferences it was already told.",
                active: "One memory_search returns three memories before it answers.",
                auto: "The same three memories are in context before the first token, with no search.",
            },
        },
        {
            label: "Trail shoes",
            setup: "Last month you told the assistant: “I bought the Atlas trail shoes in size 42” and “the merino socks ran small, so I exchanged them.”",
            memories: [
                "Bought Atlas trail shoes, size 42, last month",
                "Merino socks ran small; exchanged for a larger size",
            ],
            question: "My trail shoes feel tight. What are my options?",
            activeQuery: "trail shoe order",
            preflightQueries: ["trail shoes", "returns"],
            answers: {
                none: "Most trail shoes loosen slightly after a few runs. If they still feel tight, check the retailer's return or exchange window and bring your order number.",
                active: "You bought the Atlas trail shoes in size 42 last month. If they still feel tight, ask for a half-size exchange to 42.5 while the return window is open. The socks you exchanged suggest sizing up worked.",
                auto: "Your size 42 Atlas order from last month is still inside the usual exchange window. Ask for 42.5, the same size-up that fixed the merino socks.",
            },
            deltas: {
                none: "Answers the general policy, not your order.",
                active: "memory_search returns the order and the earlier sock exchange.",
                auto: "Preload and preflight surface both memories before the first token.",
            },
        },
        {
            label: "Lisbon dinner",
            setup: "You told the assistant: “I'm vegetarian and allergic to shellfish” and “I'm in Lisbon the first week of May.”",
            memories: [
                "Vegetarian; allergic to shellfish",
                "In Lisbon the first week of May",
            ],
            question: "Find me a dinner spot for my trip.",
            activeQuery: "diet and travel plans",
            preflightQueries: ["food restrictions", "Lisbon trip"],
            answers: {
                none: "Lisbon has many well-reviewed dinner spots. Tell me your dates, budget and any dietary needs, and I can suggest a few.",
                active: "For your first week of May in Lisbon, try a vegetarian kitchen such as Ao 26. I filtered out seafood-led places because of your shellfish allergy.",
                auto: "Ao 26 in Lisbon fits: vegetarian menu, no shellfish risk, and open your first week of May. Book ahead for dinner.",
            },
            deltas: {
                none: "No dates, no diet. It has to ask.",
                active: "memory_search returns your diet and your trip dates.",
                auto: "Both memories are preloaded and preflighted before the first token.",
            },
        },
    ];
    /* check-copy: on */

    global.Memoires = { escapeHtml, SCENARIOS };
})(window);
