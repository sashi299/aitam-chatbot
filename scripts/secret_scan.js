/**
 * Phase 6 check: scan the deployed client bundle (HTML + JS assets served
 * to browsers) for leaked secrets. Server-side env keys must never appear.
 * Usage: node scripts/secret_scan.js [baseUrl]
 */
const BASE = process.argv[2] || "https://aitam-chatbot.vercel.app";

const PATTERNS = [
  /sk-[A-Za-z0-9_-]{16,}/g,
  /gsk_[A-Za-z0-9]{16,}/g,
  /AIza[A-Za-z0-9_-]{20,}/g,
  /LLM_API_KEY/g,
  /OPENAI_API_KEY/g,
  /GROQ_API_KEY/g,
  /DATABASE_URL/g,
  /postgres(ql)?:\/\/[^\s"'<>]+/g,
  /xox[baprs]-[A-Za-z0-9-]{10,}/g,
];

function scan(label, text) {
  const found = new Set();
  for (const re of PATTERNS) {
    re.lastIndex = 0;
    for (const m of String(text || "").matchAll(re)) found.add(m[0].slice(0, 60));
  }
  console.log(`${label}: ${found.size ? [...found].join(" | ") : "clean"}`);
  return found.size;
}

(async () => {
  const html = await (await fetch(BASE + "/")).text();
  let total = scan("index.html(inline)", html);
  const srcs = [...html.matchAll(/src="([^"]+\.js)"/g)].map((m) => m[1]);
  console.log(`script assets: ${srcs.length}`);
  for (const s of srcs.slice(0, 20)) {
    const url = new URL(s, BASE).href;
    try {
      const t = await (await fetch(url)).text();
      total += scan(url.split("/").pop().slice(0, 50), t);
    } catch (e) {
      console.log(`${url}: FETCH FAIL ${String((e && e.message) || e).slice(0, 80)}`);
    }
  }
  console.log(`TOTAL SUSPICIOUS HITS: ${total}`);
  process.exit(total ? 2 : 0);
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
