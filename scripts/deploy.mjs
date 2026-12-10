// Deploys the stack to Aevum testnet:
//   - ERC-8004 Identity + Reputation registries (reuses canonical/official ones if present)
//   - AllowanceVault bound to tUSD8 and the Identity registry
import "./export-abi.mjs";
import { TUSD8, addr, addrUrl, aevum, artifact, confirm, publicClient, saveDeployment, txUrl, wallet } from "./lib.mjs";

// Canonical ERC-8004 addresses used on other EVM chains. Used only if code exists on 44005.
const CANONICAL = {
  identity: "0x8004A169FB4a3325136EB29fA0ceB6D2e539a432",
  reputation: "0x8004BAa17C55a88189AE136b182e5fdA19dE9b63",
};

const owner = wallet("OWNER_PRIVATE_KEY");
const chainId = await publicClient.getChainId();
if (chainId !== aevum.id) throw new Error(`RPC is on chain ${chainId}, expected ${aevum.id}`);

const hasCode = async (a) => { const c = await publicClient.getCode({ address: a }); return !!c && c !== "0x"; };
if (!(await hasCode(TUSD8))) throw new Error(`No contract at tUSD8 address ${TUSD8}`);

async function deploy(name, args = []) {
  const { abi, bytecode } = artifact(name);
  console.log(`Deploying ${name.split("/").pop()} …`);
  const hash = await owner.deployContract({ abi, bytecode, args });
  console.log(`  tx: ${txUrl(hash)}`);
  const r = await confirm(hash);
  console.log(`  ✅ ${addrUrl(r.contractAddress)}`);
  return { address: r.contractAddress, hash, block: Number(r.blockNumber) };
}

async function pickRegistry(kind, envName, artifactName, args) {
  const fromEnv = process.env[envName];
  if (fromEnv) {
    if (!(await hasCode(fromEnv))) throw new Error(`${envName}=${fromEnv} has no code on chain ${aevum.id}`);
    console.log(`Using ${kind} registry from ${envName}: ${fromEnv}`);
    return { address: addr(fromEnv), source: "env" };
  }
  if (await hasCode(CANONICAL[kind])) {
    console.log(`Using canonical ERC-8004 ${kind} registry: ${CANONICAL[kind]}`);
    return { address: CANONICAL[kind], source: "canonical" };
  }
  const d = await deploy(artifactName, args);
  return { ...d, source: "deployed" };
}

console.log(`Deployer/owner: ${owner.account.address}\n`);
const identity = await pickRegistry("identity", "IDENTITY_REGISTRY", "erc8004/IdentityRegistry", []);
const reputation = await pickRegistry("reputation", "REPUTATION_REGISTRY", "erc8004/ReputationRegistry", [identity.address]);
const vault = await deploy("AllowanceVault", [TUSD8, identity.address]);

const d = {
  chainId: aevum.id,
  rpcUrl: aevum.rpcUrls.default.http[0],
  explorer: aevum.blockExplorers.default.url,
  vault: vault.address,
  token: TUSD8,
  tokenDecimals: 6,
  identityRegistry: identity.address,
  reputationRegistry: reputation.address,
  registrySource: identity.source,
  deployTx: vault.hash,
  deployBlock: vault.block,
  owner: owner.account.address,
};
saveDeployment(d);

console.log(`\nSaved deployments/aevum.json and web/config.js`);
console.log(`\nVerify source on the Aevum explorer:`);
console.log(`  npx hardhat verify --network aevum ${d.vault} ${TUSD8} ${d.identityRegistry}`);
if (identity.source === "deployed") console.log(`  npx hardhat verify --network aevum ${d.identityRegistry}`);
if (reputation.source === "deployed") console.log(`  npx hardhat verify --network aevum ${d.reputationRegistry} ${d.identityRegistry}`);
