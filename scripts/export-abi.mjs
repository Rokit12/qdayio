// Writes the vault ABI for the browser dashboard (web/abi.js).
import fs from "node:fs";
import path from "node:path";
import { ROOT, vaultAbi } from "./lib.mjs";
fs.mkdirSync(path.join(ROOT, "web"), { recursive: true });
fs.writeFileSync(path.join(ROOT, "web", "abi.js"), `window.VAULT_ABI = ${JSON.stringify(vaultAbi())};\n`);
console.log("wrote web/abi.js");
