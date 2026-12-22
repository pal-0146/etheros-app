/**
 * Deploys EtherosDataVault and syncs ABI + address into backend/ and frontend/.
 *
 *   npx hardhat run scripts/deploy.js --network localhost
 *   npx hardhat run scripts/deploy.js --network sepolia
 *
 * Optional env: FEE_RECIPIENT (defaults to deployer), PLATFORM_FEE_BPS (defaults to 0).
 */
const hre = require("hardhat");
const { exportAbi, recordDeployment, CONTRACT_NAME } = require("./sync");

async function main() {
  const { ethers, network } = hre;
  const [deployer] = await ethers.getSigners();
  const feeRecipient = process.env.FEE_RECIPIENT || deployer.address;
  const feeBps = Number(process.env.PLATFORM_FEE_BPS || 0);
  const { chainId } = await ethers.provider.getNetwork();

  console.log(`Network:        ${network.name} (chainId ${chainId})`);
  console.log(`Deployer:       ${deployer.address}`);
  console.log(`Fee recipient:  ${feeRecipient} (${feeBps} bps)`);

  const factory = await ethers.getContractFactory(CONTRACT_NAME);
  const vault = await factory.deploy(deployer.address, feeRecipient, feeBps);
  const deployTx = vault.deploymentTransaction();
  const receipt = await deployTx.wait();
  const address = await vault.getAddress();

  console.log(`${CONTRACT_NAME} deployed to: ${address} (block ${receipt.blockNumber})`);

  exportAbi();
  recordDeployment({
    chainId: Number(chainId),
    network: network.name,
    address,
    blockNumber: receipt.blockNumber,
    deployer: deployer.address,
    txHash: deployTx.hash,
  });
  console.log("Synced ABI + deployment to backend/app/contracts and frontend/lib/generated.");
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
