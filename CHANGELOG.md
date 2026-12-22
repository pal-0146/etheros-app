# Changelog

All notable changes to **Etheros** are documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [1.0.0] - 2026-12-22

### Added
- **Smart Contracts (`contracts/`)**:
  - Introduced `EtherosDataVault.sol` (Solidity `0.8.24`, OpenZeppelin v5 `Ownable`, `Pausable`, `ReentrancyGuard`).
  - Support for IPFS `cid` + SHA-256 `contentHash` anchoring across `Public`, `Paid` (multi-buyer irrevocable ETH access), and `Private` (wallet allow-list + batch grants + revocation) visibility tiers.
  - Pull-payment ETH proceeds (`pendingWithdrawals` + `withdraw()`), configurable platform fee (`MAX_FEE_BPS = 1000`), and gas-safe paginated views (`getAssets(offset, limit)`).
  - Automatic ABI and deployment address synchronization (`scripts/deploy.js`, `scripts/export-abi.js`) into `backend/` and `frontend/`.
  - Comprehensive 25-test Hardhat unit test suite and Sepolia network configuration.
- **FastAPI Backend (`backend/`)**:
  - Sign-In with Ethereum (EIP-4361) nonce issuance, signature recovery, replay protection, and JWT bearer sessions.
  - Pluggable IPFS storage layer supporting **Pinata**, **Kubo**, and a zero-config **Local CIDv1** dev store.
  - Per-file **AES-256-GCM** envelope encryption (`ETHR\x01` format) for protected assets.
  - Asynchronous `web3.py` event indexer and live `hasAccess` verification.
  - PostgreSQL-first async persistence (`SQLAlchemy` + `asyncpg`) with automatic SQLite dev fallback (`aiosqlite`).
  - `pytest` async test suite and `ruff` lint/format configuration.
- **Next.js 15 Frontend (`frontend/`)**:
  - Multi-page App Router interface: Explorer (`/`), Publish Data Asset (`/share`), Asset Detail & Owner Access Manager (`/assets/[id]`), and Personal Data Vault (`/vault`).
  - SIWE authentication integration, drag-and-drop IPFS uploader, live SHA-256 integrity verifier, dark/light theme toggle, and zero-warning injected wallet configuration when WalletConnect Project ID is omitted.
- **Infrastructure & CI**:
  - GitHub Actions parallel CI workflow (`.github/workflows/ci.yml`) testing Hardhat contracts, FastAPI backend, and Next.js production build.
  - Optional local PostgreSQL 16 + Kubo IPFS stack (`infra/docker-compose.yml`).
  - Architecture guide (`docs/architecture.md`), `CONTRIBUTING.md`, and MIT `LICENSE`.

### Removed
- Replaced legacy single-buyer text-only `Market.sol` and `MarketBoard.tsx` prototype with `EtherosDataVault`.
