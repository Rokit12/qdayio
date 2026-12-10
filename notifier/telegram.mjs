// Owner alerts on Telegram: approval requests (with a button to the dashboard),
// payments, low daily budget, revocations and freezes.
//
// The bot holds NO keys: it only reads chain events. Approving still happens in
// the dashboard with the owner's own wallet.
//
// Setup: create a bot with @BotFather → TELEGRAM_BOT_TOKEN; message the bot, then
// get your chat id from https://api.telegram.org/bot<TOKEN>/getUpdates → TELEGRAM_CHAT_ID.
// Without these, runs in dry-run mode and prints messages to the console.
//
// Usage: npm run notify
import { parseAbiItem } from "viem";
import { fmt, getLogsChunked, loadDeployment, publicClient, txUrl } from "../scripts/lib.mjs";

const d = loadDeployment();
const TOKEN = process.env.TELEGRAM_BOT_TOKEN;
const CHAT = process.env.TELEGRAM_CHAT_ID;
const DASH = process.env.DASHBOARD_URL ?? "http://localhost:5173";
const POLL_MS = Number(process.env.NOTIFY_POLL_MS ?? 5000);
const OWNER = d.owner;
const short = (a) => `${a.slice(0, 6)}…${a.slice(-4)}`;
const MAX = 2n ** 256n - 1n;

const EVENTS = {
  PaymentRequested: parseAbiItem("event PaymentRequested(uint256 indexed requestId, address indexed owner, address indexed agent, address merchant, uint256 amount, bytes32 invoiceId)"),
  PaymentExecuted: parseAbiItem("event PaymentExecuted(address indexed owner, address indexed agent, address indexed merchant, uint256 amount, bytes32 invoiceId, uint256 requestId)"),
  SessionRevoked: parseAbiItem("event SessionRevoked(address indexed owner, address indexed agent)"),
  SessionGranted: parseAbiItem("event SessionGranted(address indexed owner, address indexed agent, uint256 perTxCap, uint256 dailyCap, uint64 expiry, address[] merchants)"),
  FrozenSet: parseAbiItem("event FrozenSet(address indexed owner, bool frozen)"),
};
const VIEW_ABI = [
  { type: "function", name: "remainingToday", stateMutability: "view", inputs: [{ type: "address" }, { type: "address" }], outputs: [{ type: "uint256" }] },
  { type: "function", name: "sessions", stateMutability: "view", inputs: [{ type: "address" }, { type: "address" }], outputs: [{ type: "uint128" }, { type: "uint128" }, { type: "uint128" }, { type: "uint64" }, { type: "uint64" }, { type: "uint32" }, { type: "bool" }] },
];

async function notify(text, button) {
  if (!TOKEN || !CHAT) return console.log(`[dry-run] ${text.replace(/<[^>]+>/g, "")}${button ? `  [${button.text} → ${button.url}]` : ""}`);
  const body = { chat_id: CHAT, text, parse_mode: "HTML", disable_web_page_preview: true };
  if (button) body.reply_markup = { inline_keyboard: [[button]] };
  for (let i = 0; i < 3; i++) {
    const r = await fetch(`https://api.telegram.org/bot${TOKEN}/sendMessage`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) }).catch(() => null);
    if (r?.ok) return;
    await new Promise((s) => setTimeout(s, 1000 * (i + 1)));
  }
  console.error("Telegram send failed after 3 attempts");
}

const lowAlerted = new Set();
async function format(name, l) {
  const a = l.args;
  const link = `<a href="${txUrl(l.transactionHash)}">tx</a>`;
  switch (name) {
    case "PaymentRequested":
      return [`🙋 <b>Approval needed</b>\nAgent ${short(a.agent)} wants to pay <b>${fmt(a.amount)}</b> to ${short(a.merchant)} (request #${a.requestId}) · ${link}`,
        DASH.startsWith("https://") ? { text: "Review & approve", url: DASH } : null];
    case "PaymentExecuted": {
      const msg = [`💸 ${fmt(a.amount)} paid to ${short(a.merchant)} by agent ${short(a.agent)}${a.requestId === MAX ? "" : " (you approved)"} · ${link}`];
      // Low-budget warning once per window.
      const [, daily] = await publicClient.readContract({ address: d.vault, abi: VIEW_ABI, functionName: "sessions", args: [OWNER, a.agent] });
      const left = await publicClient.readContract({ address: d.vault, abi: VIEW_ABI, functionName: "remainingToday", args: [OWNER, a.agent] });
      const key = `${a.agent}:${Math.floor(Date.now() / 86_400_000)}`;
      if (daily > 0n && left * 5n < daily && !lowAlerted.has(key)) {
        lowAlerted.add(key);
        msg.push(`\n⚠️ Agent ${short(a.agent)} has only <b>${fmt(left)}</b> left of its ${fmt(daily)} daily budget.`);
      }
      return [msg.join(""), null];
    }
    case "SessionGranted":
      return [`🔑 Key granted to ${short(a.agent)}: ≤ ${fmt(a.perTxCap)}/payment, ≤ ${fmt(a.dailyCap)}/day · ${link}`, null];
    case "SessionRevoked":
      return [`🚫 Key revoked for agent ${short(a.agent)} · ${link}`, null];
    case "FrozenSet":
      return [a.frozen ? `⛔ <b>Vault frozen.</b> All agent payments are blocked · ${link}` : `▶️ Vault unfrozen · ${link}`, null];
  }
}

let from = BigInt(process.env.NOTIFY_FROM_BLOCK ?? (await publicClient.getBlockNumber()) + 1n);
console.log(`🔔 Watching vault ${d.vault} for owner ${OWNER} from block ${from}${TOKEN && CHAT ? "" : " (dry-run: set TELEGRAM_BOT_TOKEN and TELEGRAM_CHAT_ID)"}`);

async function tick() {
  const latest = await publicClient.getBlockNumber();
  if (latest < from) return;
  const batches = await Promise.all(Object.entries(EVENTS).map(async ([name, event]) =>
    (await getLogsChunked({ address: d.vault, event, args: { owner: OWNER }, fromBlock: from, toBlock: latest })).map((l) => ({ name, l }))));
  const all = batches.flat().sort((x, y) => Number(x.l.blockNumber - y.l.blockNumber) || x.l.logIndex - y.l.logIndex);
  for (const { name, l } of all) {
    const [text, button] = await format(name, l);
    await notify(text, button);
  }
  from = latest + 1n;
}

const loop = async () => {
  try { await tick(); } catch (e) { console.error("poll error:", e.shortMessage ?? e.message); }
  if (!process.env.NOTIFY_ONCE) setTimeout(loop, POLL_MS);
};
loop();
