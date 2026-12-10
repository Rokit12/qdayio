// Generates fresh testnet-only keys for the agent and two demo merchants.
// Paste the output into .env. Never reuse these keys anywhere else.
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";

const make = (label) => {
  const pk = generatePrivateKey();
  return { label, pk, address: privateKeyToAccount(pk).address };
};

const agent = make("AGENT");
const a = make("MERCHANT_A");
const b = make("MERCHANT_B");

console.log("# --- add to .env (testnet only) ---");
console.log(`AGENT_PRIVATE_KEY=${agent.pk}`);
console.log(`# agent address: ${agent.address}  <- fund with tQDAY from https://faucet.qday.info/en`);
console.log(`MERCHANT_A=${a.address}`);
console.log(`MERCHANT_A_PRIVATE_KEY=${a.pk}`);
console.log(`# merchant A runs the x402 server and relays payments; fund it with tQDAY too`);
console.log(`MERCHANT_B=${b.address}`);
