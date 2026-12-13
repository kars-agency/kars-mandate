// Guarding MCP tools: wrap the tool callback you would pass to an MCP server's registerTool/tool().
// The wrapper needs no MCP SDK; it returns standard CallToolResult objects.
// Run: node examples/mcp-tool.js
import { Mandate, guardTool } from "../src/index.js";

const m = new Mandate();
m.defineAction("files.delete", { level: 3, approval: true });
m.defineAction("files.read", { level: 1 });
m.registerPrincipal({ id: "coding-agent", kind: "agent", level: 3, actions: ["files.read", "files.delete"] });
m.registerPrincipal({ id: "observer-agent", kind: "agent", level: 1, actions: ["files.read"] });
m.registerPrincipal({ id: "lead-dev", kind: "human", level: 4, actions: ["*"], canApprove: true });

// In a real server the principal comes from the authenticated session (e.g. extra.authInfo).
const whoIsCalling = (extra) => extra.authInfo?.clientId;

const readTool = guardTool(m, { action: "files.read", principal: whoIsCalling },
  async ({ path }) => ({ content: [{ type: "text", text: `contents of ${path}` }] }));
const deleteTool = guardTool(m, { action: "files.delete", principal: whoIsCalling },
  async ({ path }) => ({ content: [{ type: "text", text: `deleted ${path}` }] }));

// e.g. server.registerTool("read_file", { inputSchema }, readTool)
console.log(await readTool({ path: "README.md" }, { authInfo: { clientId: "observer-agent" } }));
console.log(await deleteTool({ path: "src/" }, { authInfo: { clientId: "observer-agent" } }));

const first = await deleteTool({ path: "tmp/cache" }, { authInfo: { clientId: "coding-agent" } });
console.log(first);
const approvalId = first.content[0].text.split("Approval id: ")[1];
m.approve("lead-dev", approvalId, "cache only");
console.log(await deleteTool({ path: "tmp/cache" }, { authInfo: { clientId: "coding-agent" }, _meta: { approvalId } }));
console.log("verify:", m.verify());
