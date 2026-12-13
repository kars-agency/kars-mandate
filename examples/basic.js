// Basic use: one agent, one human approver, a budget and an approval-gated action.
// Run: node examples/basic.js
import { Mandate, MandateError } from "../src/index.js";

const m = new Mandate();
m.defineAction("crm.read", { level: 1, estimateCents: 0 });
m.defineAction("email.send", { level: 2, approval: true, estimateCents: 0.1,
  validate: (p) => {
    if (typeof p?.to !== "string" || !p.to.includes("@")) throw new Error("to must be an email address");
    return { to: p.to, subject: String(p.subject ?? "").slice(0, 200) };
  } });

m.registerPrincipal({ id: "sales-agent", kind: "agent", level: 2, actions: ["crm.read", "email.send"], budgetCents: 50 });
m.registerPrincipal({ id: "maria", kind: "human", level: 4, actions: ["*"], canApprove: true, canAdminister: true });

const leads = await m.execute("sales-agent", "crm.read", { segment: "barbers" }, async () => ["lead-1", "lead-2"]);
console.log("crm.read ->", leads.result);

const draft = { to: "owner@example.com", subject: "Online booking for your shop" };
const pending = await m.execute("sales-agent", "email.send", draft, async () => "sent");
console.log("email.send ->", pending.status, pending.approvalId);

m.approve("maria", pending.approvalId, "Looks good");
const sent = await m.execute("sales-agent", "email.send", draft, async () => "sent", { approvalId: pending.approvalId });
console.log("email.send after approval ->", sent.status, sent.result);

try {
  await m.execute("sales-agent", "email.send", { ...draft, to: "everyone@example.com" }, async () => "sent", { approvalId: pending.approvalId });
} catch (e) {
  if (!(e instanceof MandateError)) throw e;
  console.log("reusing the approval for other params ->", e.code);
}

console.log("budget:", m.budget("sales-agent"));
console.log("ledger entries:", m.ledger().length, "verify:", m.verify());
