// Demo x402 merchant API built on merchant/x402-middleware.mjs.
//
//   1. Client calls a paid endpoint with no payment  -> 402 + payment requirements
//   2. Agent signs an EIP-712 PayIntent (no gas) and retries with X-PAYMENT
//   3. Middleware relays payWithSig() on Aevum, verifies the receipt, rates the
//      agent via ERC-8004, and lets the request through with X-PAYMENT-RESPONSE.
//
// Usage: npm run merchant   (env: MERCHANT_A_PRIVATE_KEY, MERCHANT_PORT=8402)
import http from "node:http";
import { aevum, fmt, loadDeployment, wallet } from "../scripts/lib.mjs";
import { createPaywall } from "./x402-middleware.mjs";

const PORT = Number(process.env.MERCHANT_PORT ?? 8402);
const d = loadDeployment();
const signer = wallet("MERCHANT_A_PRIVATE_KEY");

// Optional: divide all prices (e.g. MERCHANT_PRICE_DIVISOR=100 for small testnet budgets).
const DIV = BigInt(process.env.MERCHANT_PRICE_DIVISOR ?? 1);

/** Priced resources (amounts in tUSD8 base units, 6 decimals). */
const CATALOG = {
  "/api/market-report": {
    price: 250_000n / DIV,
    description: "Live QDAY market snapshot",
    body: () => ({ symbol: "QDAY", price: +(1 + Math.random() * 0.05).toFixed(4), volume24h: 1_284_331, source: "demo", at: new Date().toISOString() }),
  },
  "/api/weather-risk": {
    price: 1_500_000n / DIV,
    description: "Shipping-lane weather risk score",
    body: () => ({ lane: "HKG-LAX", riskScore: Math.round(Math.random() * 100), at: new Date().toISOString() }),
  },
  "/api/deep-research": {
    price: 15_000_000n / DIV, // above typical agent caps on purpose
    description: "Analyst-grade research report",
    body: () => ({ title: "Post-quantum payments outlook", pages: 42 }),
  },
};

const paywall = createPaywall({ deployment: d, signer, routes: CATALOG });
const json = (res, code, obj) => {
  res.writeHead(code, { "content-type": "application/json", "access-control-allow-origin": "*", "access-control-expose-headers": "X-PAYMENT-RESPONSE" });
  res.end(JSON.stringify(obj, null, 2));
};

const server = http.createServer((req, res) => {
  const path = new URL(req.url, "http://x").pathname;
  if (req.method === "OPTIONS") {
    res.writeHead(204, { "access-control-allow-origin": "*", "access-control-allow-headers": "X-PAYMENT", "access-control-allow-methods": "GET" });
    return res.end();
  }
  if (path === "/health") return json(res, 200, { ok: true, payTo: signer.account.address, vault: d.vault, chainId: aevum.id });
  if (path === "/") {
    return json(res, 200, {
      merchant: signer.account.address,
      catalog: Object.fromEntries(Object.entries(CATALOG).map(([k, v]) => [k, { price: fmt(v.price), description: v.description }])),
    });
  }
  // Paid routes: the middleware either answers 402 or calls next() once paid.
  paywall(req, res, () => {
    const item = CATALOG[path];
    if (!item) return json(res, 404, { error: "Not found" });
    json(res, 200, { data: item.body(), paid: fmt(req.x402.amount), tx: req.x402.txHash });
  });
});

server.listen(PORT, () => {
  console.log(`🏪 x402 merchant ${signer.account.address} listening on http://localhost:${PORT}`);
  console.log(`   vault ${d.vault} · chain ${aevum.id}`);
  for (const [p, v] of Object.entries(CATALOG)) console.log(`   GET ${p}  ${fmt(v.price)}  ${v.description}`);
});
