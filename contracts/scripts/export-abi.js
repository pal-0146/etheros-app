#!/usr/bin/env node
const { exportAbi } = require("./sync");

const abi = exportAbi();
console.log(`Exported EtherosDataVault ABI (${abi.length} entries) to backend/ and frontend/.`);
