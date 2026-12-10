// LOCAL REHEARSAL ONLY: deploys a 6-decimal mock token and mints to the owner,
// so you can run the full flow on `npm run local:node` before using testnet.
import { parseUnits } from "viem";
import { artifact, confirm, publicClient, wallet } from "./lib.mjs";

const owner = wallet("OWNER_PRIVATE_KEY");
const { abi, bytecode } = artifact("test/MockUSD");
const hash = await owner.deployContract({ abi, bytecode });
const { contractAddress } = await confirm(hash);
await confirm(await owner.writeContract({ address: contractAddress, abi, functionName: "mint", args: [owner.account.address, parseUnits("1000", 6)] }));
console.log(`Mock token: ${contractAddress}\nRun the rest with TUSD8_ADDRESS=${contractAddress}`);
