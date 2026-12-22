# Contributing to Etheros

Thank you for contributing to **Etheros**!

## Repository Layout

- `contracts/` — Solidity smart contracts (`EtherosDataVault.sol`), Hardhat tests, and ABI sync scripts
- `backend/` — Python 3.12 + FastAPI API, SIWE auth, IPFS drivers, AES-256-GCM encryption, and Ethereum indexer
- `frontend/` — Next.js 15 + React 19 + Tailwind + wagmi/viem/RainbowKit web application
- `infra/` — Docker Compose stack for local PostgreSQL 16 and Kubo IPFS

## Branching & Commit Conventions

1. Branch from `main` using descriptive prefixes:
   - `feat/<topic>`
   - `fix/<topic>`
   - `chore/<topic>`
   - `docs/<topic>`
2. Follow **Conventional Commits**:
   - `feat(contracts): add expiry timestamp to temporary grants`
   - `fix(backend): handle Kubo gateway timeout cleanly`
   - `feat(frontend): add MIME badge filter to explorer`
3. Whenever `EtherosDataVault.sol` changes, run `npm --prefix contracts run export-abi` and commit the updated ABI files in `backend/app/contracts/` and `frontend/lib/generated/`.

## Pre-PR Verification

Run all three test/build checks locally before opening a Pull Request:

```bash
# 1. Smart contracts
cd contracts && npm test

# 2. FastAPI backend
cd ../backend && ruff check . && ruff format --check . && pytest -v

# 3. Next.js frontend
cd ../frontend && npm run typecheck && npm run lint && npm run build
```
