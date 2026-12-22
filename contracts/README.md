# Etheros Smart Contracts (`v1.0.0`)

Solidity `0.8.24` smart contracts built on Hardhat, Ethers v6, and OpenZeppelin v5.

## `EtherosDataVault.sol`

On-chain registry and access controller for IPFS-backed data assets:

- **Cryptographic anchoring**: stores `cid` (IPFS CIDv1) and `contentHash` (`bytes32` SHA-256 digest of plaintext).
- **Three visibility modes**:
  - `Public`: free access while active, with on-chain provenance and hash verification.
  - `Paid`: multi-buyer ETH purchase (`purchaseAccess`) granting permanent, irrevocable read rights.
  - `Private`: owner-managed wallet allow-list (`grantAccess`, `grantAccessBatch`, `revokeAccess`).
- **Pull-payment security**: proceeds accumulate in `pendingWithdrawals` and are claimed via `withdraw()` (`ReentrancyGuard`).
- **Bounded pagination**: `getAssets(offset, limit)` caps page size at `MAX_PAGE = 100` so RPC calls never hit block gas limits.

## Commands

```bash
cd contracts
npm install
npm test                    # Run 25 Hardhat unit tests
npm run node                # Start local Hardhat JSON-RPC node (chainId 31337)
npm run deploy:local        # Deploy & auto-sync ABI + address to backend/ and frontend/
npm run deploy:sepolia      # Deploy to Sepolia (requires SEPOLIA_RPC_URL + DEPLOYER_PRIVATE_KEY)
npm run export-abi          # Re-export ABI without deploying
```
