#!/usr/bin/env node
// MCP server: lets any MCP-capable assistant (Claude Desktop, Claude Code, Cursor,
// agent frameworks…) spend from an Allowance Vault through a scoped session key.
//
// The assistant gets tools, not keys to the treasury: every payment is bounded by
// the owner's on-chain caps, allowlist, expiry and freeze switch.
//
// Run:  node mcp/server.mjs   (stdio transport; reads .env from the repo root)
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";
import { createAgentContext } from "../agent/core.mjs";
import { runTool, TOOLS } from "../agent/tools.mjs";

// stdout is the MCP channel: send all logging to stderr.
console.log = (...a) => console.error(...a);

const ctx = createAgentContext();
const server = new McpServer({ name: "allowance-vault", version: "1.0.0" });

/** Convert the shared JSON-schema tool inputs to zod shapes for the SDK. */
function zodShape(schema) {
  const shape = {};
  for (const [k, v] of Object.entries(schema.properties ?? {})) {
    let t = z.string().describe(v.description ?? k);
    if (!(schema.required ?? []).includes(k)) t = t.optional();
    shape[k] = t;
  }
  return shape;
}

const READ_ONLY = new Set(["get_spending_status", "get_agent_reputation"]);

for (const tool of TOOLS) {
  server.registerTool(
    tool.name,
    {
      title: tool.name.replace(/_/g, " "),
      description: tool.description,
      inputSchema: zodShape(tool.input_schema),
      annotations: { readOnlyHint: READ_ONLY.has(tool.name), openWorldHint: true },
    },
    async (args) => {
      const result = await runTool(ctx, tool.name, args);
      return { content: [{ type: "text", text: JSON.stringify(result, null, 2) }], isError: !!result?.error };
    },
  );
}

await server.connect(new StdioServerTransport());
console.error(`allowance-vault MCP ready · agent ${ctx.agent.account.address} · vault ${ctx.d.vault}`);
