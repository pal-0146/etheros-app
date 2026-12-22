# Etheros (`v1.0.0`)

**Decentralized, verifiable data-sharing and monetization on Ethereum + IPFS.**

[![License: MIT](https://img.shields.io/badge/License-MIT-indigo.svg)](./LICENSE)
[![Version](https://img.shields.io/badge/version-1.0.0-emerald.svg)](./CHANGELOG.md)

Etheros combines **IPFS content addressing (CIDv1)**, **AES-256-GCM envelope encryption**, and **Ethereum smart-contract access control (`EtherosDataVault.sol`)** so creators and teams can publish open datasets, sell irrevocable multi-buyer access for ETH, or share confidential files directly wallet-to-wallet with instant revocation and end-to-end SHA-256 integrity proofs.

---

## Key Features

- **On-Chain Provenance & Access Control (`EtherosDataVault.sol`)**:
  - Anchors IPFS `cid` and plaintext `bytes32` SHA-256 `contentHash` on Ethereum (Hardhat local & Sepolia).
  - **Public** (free verified downloads), **Paid** (multi-buyer ETH purchases with pull-payment `withdraw()`), and **Private** (single & batch wallet allow-listing + revocation).
  - Gas-bounded pagination (`getAssets(offset, limit)`), OpenZeppelin v5 `ReentrancyGuard`, `Pausable`, and `Ownable`.
- **FastAPI Backend (`backend/`)**:
  - **Sign-In with Ethereum (EIP-4361 / SIWE)** nonce + signature verification issuing JWT sessions.
  - **Pluggable IPFS Drivers**: switch seamlessly via `IPFS_PROVIDER` between **Pinata**, **Kubo** (`go-ipfs`), and a zero-config **Local CIDv1** dev store.
  - **AES-256-GCM Envelope Encryption**: Paid & Private files are encrypted with unique 256-bit data keys before touching IPFS and decrypted only after live `contract.hasAccess(id, wallet)` verification.
  - **PostgreSQL-First Persistence** (`SQLAlchemy 2.x` + `asyncpg`) with automatic **SQLite** fallback for zero-setup local development.
- **Next.js 15 Web Application (`frontend/`)**:
  - **Explorer (`/`)**: live metrics, search, visibility filters, sorting, and real-time on-chain audit feed.
  - **Publish (`/share`)**: drag-and-drop IPFS pinning, encryption toggle, and 1-click Ethereum anchoring.
  - **Asset Detail (`/assets/[id]`)**: live IPFS SHA-256 integrity verification, ETH purchase, decrypted download, and owner access manager (grant, batch grant, revoke, edit, delist).
  - **My Vault (`/vault`)**: personal published, purchased, and shared-with-me assets plus claimable ETH earnings withdrawal.

---

## Monorepo Structure

```text
etheros-app/
├── .github/workflows/ci.yml   # Parallel CI: Hardhat, FastAPI (Ruff + Pytest), Next.js build
├── contracts/                 # Solidity 0.8.24 + Hardhat + Ethers v6 + ABI sync scripts
├── backend/                   # Python 3.12 + FastAPI + web3.py + SQLAlchemy + Pytest
├── frontend/                  # Next.js 15 + React 19 + Tailwind + wagmi/viem/RainbowKit
├── infra/docker-compose.yml   # Optional local PostgreSQL 16 + Kubo IPFS stack
├── docs/architecture.md       # Deep-dive system & cryptographic architecture
├── CHANGELOG.md
├── CONTRIBUTING.md
└── LICENSE                    # MIT
```

---

## Quick Start (Zero-Config Local Stack)

### Prerequisites
- **Node.js 20+** and `npm`
- **Python 3.11+** (tested on Python 3.12)
- *(Optional)* Docker Desktop (for local PostgreSQL 16 + Kubo IPFS) and MetaMask / Rabby browser wallet

### 1. Install & Start Local Ethereum Node + Deploy `EtherosDataVault`

Terminal 1 (Hardhat JSON-RPC node on `http://127.0.0.1:8545`, `chainId: 31337`):
```bash
cd contracts
npm install
npm run node
```

Terminal 2 (Deploy contract & auto-sync ABI + address into `backend/` and `frontend/`):
```bash
cd contracts
npm run deploy:local
```

### 2. Start the FastAPI Backend (`http://localhost:8000`)

Terminal 3:
```bash
cd backend
python -m venv .venv
# Windows PowerShell: .\.venv\Scripts\Activate.ps1
# macOS / Linux:      source .venv/bin/activate
pip install -r requirements-dev.txt
cp .env.example .env
uvicorn app.main:app --reload --port 8000
```
- Interactive Swagger/OpenAPI UI: `http://localhost:8000/docs`
- Out of the box, `.env` uses the zero-config `IPFS_PROVIDER=local` CIDv1 store and SQLite fallback, and automatically picks up the deployed `EtherosDataVault` address from `backend/app/contracts/deployments.json`.

### 3. Start the Next.js Frontend (`http://localhost:3000`)

Terminal 4:
```bash
cd frontend
npm install
cp .env.example .env.local
npm run dev
```
Open `http://localhost:3000`, connect MetaMask (Hardhat Localhost `http://127.0.0.1:8545`, Chain ID `31337`), and start publishing and verifying IPFS assets!

---

## Using PostgreSQL + Kubo IPFS (or Pinata)

Start local PostgreSQL 16 and Kubo IPFS containers:
```bash
npm run infra:up
```

Then set in `backend/.env`:
```env
DATABASE_URL=postgresql+asyncpg://etheros:etheros@localhost:5432/etheros
IPFS_PROVIDER=kubo
KUBO_API_URL=http://127.0.0.1:5001
```
Or for **Pinata**:
```env
IPFS_PROVIDER=pinata
PINATA_JWT=your_pinata_jwt
PINATA_GATEWAY_URL=https://your-dedicated-gateway.mypinata.cloud
```

---

## Deploying to Ethereum Sepolia

Configure `contracts/.env`:
```env
SEPOLIA_RPC_URL=https://eth-sepolia.g.alchemy.com/v2/YOUR_KEY
DEPLOYER_PRIVATE_KEY=your_private_key
ETHERSCAN_API_KEY=optional_etherscan_key
```

Deploy (auto-records chain ID `11155111` in `deployments.json`):
```bash
cd contracts
npm run deploy:sepolia
```
Update `backend/.env` with `CHAIN_ID=11155111` and `RPC_URL=<your-sepolia-rpc-url>`.

---

## Running Tests & Verification

```bash
# Smart Contracts (25 Hardhat unit tests)
cd contracts && npm test

# Backend API (Ruff linter + Pytest async test suite)
cd backend && ruff check . && pytest -v

# Frontend Web App (TypeScript + ESLint + Next.js production build)
cd frontend && npm run typecheck && npm run lint && npm run build
```

---

## Documentation & License

- Architecture & threat/crypto model: [docs/architecture.md](./docs/architecture.md)
- Release history: [CHANGELOG.md](./CHANGELOG.md)
- Contribution guide: [CONTRIBUTING.md](./CONTRIBUTING.md)
- Licensed under the [MIT License](./LICENSE).
