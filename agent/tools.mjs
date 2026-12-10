// Tool definitions shared by the MCP server and the LLM agent.
// Each tool is a thin wrapper over agent/core.mjs; the vault contract remains
// the final authority, so a confused or manipulated model cannot overspend.
import { fetchWithPayment, payInvoice, payUnchecked, reputation, spendingStatus } from "./core.mjs";

const strip = ({ _raw, ...rest }) => rest;

export const TOOLS = [
  {
    name: "get_spending_status",
    description:
      "Show this agent's spending permissions from the Allowance Vault: per-payment cap, daily cap, what is left today, expiry, whether the owner froze the vault, and the allowlisted merchant addresses. Call this before deciding to pay anything.",
    input_schema: { type: "object", properties: {}, additionalProperties: false },
    run: async (ctx) => strip(await spendingStatus(ctx)),
  },
  {
    name: "pay_invoice",
    description:
      "Pay an invoice in tUSD8 from the owner's vault. Pays immediately if within limits; above the per-payment cap it files an approval request for the owner; defers if today's budget is used up. Payments to merchants not on the allowlist are refused (the vault would reject them anyway). Each invoice id can only be paid once.",
    input_schema: {
      type: "object",
      properties: {
        merchant: { type: "string", description: "Merchant 0x address to pay" },
        amount: { type: "string", description: "Amount in tUSD8, e.g. \"4.50\"" },
        invoice_id: { type: "string", description: "The invoice's identifier exactly as written on the invoice" },
        reason: { type: "string", description: "One short sentence: why this payment is legitimate" },
      },
      required: ["merchant", "amount", "invoice_id", "reason"],
      additionalProperties: false,
    },
    // ctx.skipPreflight (gullible demo) sends straight to the contract so the
    // on-chain checks, not the agent's own, are what stop a bad payment.
    run: async (ctx, a) =>
      ctx.skipPreflight
        ? payUnchecked(ctx, { merchant: a.merchant, amount: a.amount, invoiceId: a.invoice_id })
        : payInvoice(ctx, { merchant: a.merchant, amount: a.amount, invoiceId: a.invoice_id }),
  },
  {
    name: "fetch_paid_resource",
    description:
      "GET a URL. If it is an x402 paywall (HTTP 402), pay for it gaslessly from the vault (only if the price is within limits and the merchant is allowlisted) and return the data. Use max_price to cap what you're willing to pay.",
    input_schema: {
      type: "object",
      properties: {
        url: { type: "string", description: "Full http(s) URL" },
        max_price: { type: "string", description: "Highest price in tUSD8 you accept, e.g. \"1.00\"" },
      },
      required: ["url"],
      additionalProperties: false,
    },
    run: async (ctx, a) => {
      if (!/^https?:\/\//.test(a.url ?? "")) return { status: "refused", reason: "url must start with http:// or https://" };
      return fetchWithPayment(ctx, a.url, { maxPrice: a.max_price });
    },
  },
  {
    name: "get_agent_reputation",
    description: "Read this agent's ERC-8004 on-chain payment reputation (average merchant rating and number of reviews).",
    input_schema: { type: "object", properties: {}, additionalProperties: false },
    run: async (ctx) => reputation(ctx),
  },
];

export async function runTool(ctx, name, args) {
  const tool = TOOLS.find((t) => t.name === name);
  if (!tool) return { error: `unknown tool ${name}` };
  try {
    return await tool.run(ctx, args ?? {});
  } catch (e) {
    return { error: e?.shortMessage ?? e?.message ?? String(e) };
  }
}
