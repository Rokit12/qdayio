import type { HardhatUserConfig } from "hardhat/config";
import "@nomicfoundation/hardhat-toolbox-viem";
import "dotenv/config";
import { subtask } from "hardhat/config";
import { TASK_COMPILE_SOLIDITY_GET_SOLC_BUILD } from "hardhat/builtin-tasks/task-names";

// Offline fallback: set USE_SOLCJS=1 to compile with the solc npm package
// instead of downloading the native compiler (useful in restricted CI).
if (process.env.USE_SOLCJS === "1") {
  subtask(TASK_COMPILE_SOLIDITY_GET_SOLC_BUILD, async (args: { solcVersion: string }) => {
    const compilerPath = require.resolve("solc/soljson.js");
    // Full build id (e.g. 0.8.24+commit.e11b9ed9) so explorer verification matches.
    const longVersion = require("solc").version().split(".Emscripten")[0];
    return { compilerPath, isSolcJs: true, version: args.solcVersion, longVersion };
  });
}

const PRIVATE_KEY = process.env.OWNER_PRIVATE_KEY;

const config: HardhatUserConfig = {
  solidity: {
    version: "0.8.24",
    settings: { optimizer: { enabled: true, runs: 200 }, evmVersion: "paris" },
  },
  networks: {
    // LOCAL_AEVUM=1 runs a local node that pretends to be chain 44005 so the
    // exact same scripts can be rehearsed offline before touching testnet.
    hardhat: process.env.LOCAL_AEVUM === "1" ? { chainId: 44005 } : {},
    aevum: {
      url: process.env.AEVUM_RPC_URL ?? "https://rpc-test.qday.info",
      chainId: 44005,
      accounts: PRIVATE_KEY ? [PRIVATE_KEY] : [],
    },
  },
  etherscan: {
    apiKey: { aevum: "empty" },
    customChains: [
      {
        network: "aevum",
        chainId: 44005,
        urls: {
          apiURL: "https://explorer-test.qday.info/api",
          browserURL: "https://explorer-test.qday.info",
        },
      },
    ],
  },
  sourcify: { enabled: false },
};

export default config;
