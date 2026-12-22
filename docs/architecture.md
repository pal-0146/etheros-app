# Etheros System & Security Architecture (`v1.0.0`)

Etheros decouples **storage** (IPFS), **access control & integrity anchoring** (Ethereum `EtherosDataVault.sol`), and **indexing / encryption / verified delivery** (FastAPI + PostgreSQL/SQLite + Next.js 15).

```mermaid
flowchart LR
    FE["Next.js 15 Frontend\n(App Router, wagmi/viem, RainbowKit)"]
    ETH["Ethereum Network\n(Hardhat Local / Sepolia)\nEtherosDataVault.sol"]
    BE["Python FastAPI Backend\n(SIWE Auth, Indexer, AES-256-GCM, API)"]
    DB[("PostgreSQL (Primary) /\nSQLite (Dev Fallback)")]
    IPFS["Pluggable IPFS Layer\n(Pinata / Kubo / Local CIDv1)"]

    FE -- "Wallet Tx: publishAsset, purchaseAccess, grantAccess, revokeAccess, withdraw" --> ETH
    FE -- "REST + SIWE JWT + File Streams" --> BE
    BE -- "Live hasAccess() + Event Log Polling" --> ETH
    BE -- "Indexed Assets, Grants & Audit Trail" --> DB
    BE -- "Pin / Fetch / Verify CIDv1" --> IPFS
```

---

## 1. End-to-End Lifecycle

### Publishing
1. **Authenticate (SIWE)**: Client requests a single-use nonce (`GET /api/auth/nonce`), signs an EIP-4361 message with their wallet, and receives an `HS256` bearer JWT (`POST /api/auth/verify`).
2. **Hash, Encrypt & Pin (`POST /api/ipfs/upload`)**:
   - Backend computes `contentHash = SHA-256(plaintext)`.
   - If `encrypt=true` (default for `Paid` and `Private` assets), backend generates a unique 256-bit Data Encryption Key (`DEK`), encrypts the payload with **AES-256-GCM** (`ETHR\x01 | 12-byte nonce | ciphertext + tag`), wraps the `DEK` under the server master key (`MASTER_ENCRYPTION_KEY`), and pins only the ciphertext to IPFS.
   - Returns `{ cid, contentHash, fileSize, mimeType, encrypted }`.
3. **Anchor On-Chain (`EtherosDataVault.publishAsset`)**:
   - Publisher signs an Ethereum transaction storing `cid`, `contentHash`, metadata, `visibility`, and `price` on-chain, emitting `AssetPublished`.
4. **Index**:
   - Background `Indexer` (and immediate `POST /api/assets/sync` hook) ingests contract logs idempotently into PostgreSQL (or SQLite in zero-config dev).

### Access-Gated Verified Download (`GET /api/assets/{id}/download`)
1. Backend resolves caller identity via SIWE JWT (optional for `Public` unencrypted assets, mandatory for `Paid`/`Private`/encrypted assets).
2. Backend queries `EtherosDataVault.hasAccess(id, wallet)` live on Ethereum.
3. Backend fetches raw bytes from the active IPFS driver (`Pinata`, `Kubo`, or `LocalIPFSStorage`).
4. If encrypted, backend unwraps the per-asset `DEK` and decrypts with AES-256-GCM (verifying the authentication tag and AAD).
5. Backend recomputes `SHA-256(plaintext)` and asserts exact equality with the on-chain `contentHash` before streaming bytes with `X-Etheros-Verified: true`.

---

## 2. Pluggable IPFS Storage Drivers

| `IPFS_PROVIDER` | Use Case | Mechanism |
| :--- | :--- | :--- |
| `local` | Zero-config local dev & CI | Computes canonical CIDv1 (`raw` multicodec `0x55`, `sha2-256` multihash `0x12`, base32) and re-verifies CID integrity on every read. Blocked in `APP_ENV=production`. |
| `kubo` | Self-hosted IPFS node (`infra/docker-compose.yml`) | Pins via Kubo HTTP RPC (`/api/v0/add?cid-version=1&raw-leaves=true&pin=true`) and streams via `/api/v0/cat`. |
| `pinata` | Managed cloud IPFS | Pins via `pinFileToIPFS` (`cidVersion: 1`) using `PINATA_JWT` and fetches through configured Pinata gateway. |

---

## 3. Database Strategy (PostgreSQL-First + SQLite Dev Fallback)

- **Primary**: PostgreSQL 16 via `SQLAlchemy 2.x` async engine + `asyncpg` (`DATABASE_URL=postgresql+asyncpg://...`, with automatic `postgres://` and `postgresql://` scheme normalization).
- **Local Fallback**: When `DATABASE_URL` is unset in development, Etheros automatically falls back to `sqlite+aiosqlite:///.../etheros.db` with WAL journaling and foreign-key enforcement enabled.
- **Production Guardrails**: `APP_ENV=production` fails fast at startup unless `DATABASE_URL` points to PostgreSQL, `JWT_SECRET` is strong, `MASTER_ENCRYPTION_KEY` is set, and `IPFS_PROVIDER` is `kubo` or `pinata`.
