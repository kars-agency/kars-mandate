// LLM spend control: reserve a worst-case estimate, charge the real cost reported by an OpenAI-compatible
// proxy such as LiteLLM (x-litellm-response-cost), and stop when the mission budget is used up.
// This example simulates the proxy, so it runs offline. Point `callModel` at your gateway in real use.
// Run: node examples/llm-budget.js
import { Mandate, MandateError, costCentsFromLiteLLM, JsonlFileStore } from "../src/index.js";
import os from "node:os";
import path from "node:path";

const PRICE_PER_1K_OUTPUT_CENTS = 0.5; // your model's output price, used for the worst-case estimate

async function callModel({ max_tokens }) {
  // Stand-in for: fetch("http://127.0.0.1:4000/v1/chat/completions", { ... })
  const usedTokens = Math.floor(max_tokens * 0.6);
  const headers = new Headers({ "x-litellm-response-cost": String((usedTokens / 1000) * PRICE_PER_1K_OUTPUT_CENTS / 100) });
  return { body: { choices: [{ message: { content: "…" } }] }, headers };
}

const file = path.join(os.tmpdir(), `mandate-llm-${process.pid}.jsonl`);
const m = new Mandate({ store: new JsonlFileStore(file) });
m.defineAction("llm.chat", { level: 2, estimateCents: (p) => (p.max_tokens / 1000) * PRICE_PER_1K_OUTPUT_CENTS });
m.registerPrincipal({ id: "research-agent", kind: "agent", level: 2, actions: ["llm.chat"], budgetCents: 100 });
m.defineScope("mission-RD-001", { budgetCents: 3 });

for (let i = 1; ; i++) {
  try {
    const r = await m.execute("research-agent", "llm.chat", { max_tokens: 2000 }, async ({ params }) => {
      const res = await callModel(params);
      return { result: res.body.choices[0].message.content, costCents: costCentsFromLiteLLM(res.headers) };
    }, { scope: "mission-RD-001" });
    console.log(`call ${i}: charged ${r.costCents} cents`);
  } catch (e) {
    if (!(e instanceof MandateError)) throw e;
    console.log(`call ${i}: ${e.code} — ${e.message}`);
    break;
  }
}
console.log("mission budget:", m.scopeBudget("mission-RD-001"));
console.log("audit file:", file, "verify:", m.verify());
