# Production Deployment Guide (`etheros.spal0146.com` + `etheros-api.spal0146.com`)

This guide wires together all four production layers of Etheros:

1. **Smart Contract (`EtherosDataVault.sol`)** → Ethereum **Sepolia** (`chainId: 11155111`)
2. **Database & IPFS** → Managed **PostgreSQL** (Neon / Supabase / Render / Railway) + **Pinata** IPFS
3. **FastAPI Backend (`backend/`)** → `https://etheros-api.spal0146.com` (Render / Railway / Fly.io)
4. **Next.js Frontend (`frontend/`)** → `https://etheros.spal0146.com` (Vercel)

---

## Step 1: Deploy `EtherosDataVault` to Ethereum Sepolia

Public visitors and your cloud backend cannot reach `127.0.0.1:8545` on your laptop, so production uses **Ethereum Sepolia Testnet** (or Mainnet/L2).

1. Fund a deployer wallet with free Sepolia ETH (e.g., Google Cloud Web3 Faucet or Alchemy Sepolia Faucet).
2. Create `contracts/.env` locally (never committed):
   ```env
   SEPOLIA_RPC_URL=https://ethereum-sepolia-rpc.publicnode.com
   DEPLOYER_PRIVATE_KEY=0xYOUR_SEPOLIA_PRIVATE_KEY
   ```
3. Deploy:
   ```bash
   npm run contracts:deploy:sepolia
   ```
4. Copy the printed **`EtherosDataVault deployed to: 0x...`** address (it is also auto-saved under `"11155111"` in `backend/app/contracts/deployments.json` and `frontend/lib/generated/deployments.json`).

---

## Step 2: Provision Free PostgreSQL & Pinata IPFS (if not using dev mode)

When `APP_ENV=production`:
- **PostgreSQL (`DATABASE_URL`)**: Create a free Postgres database on [Neon](https://neon.tech), [Supabase](https://supabase.com), Render, or Railway and copy its connection URL (`postgresql://...` — Etheros automatically normalizes it to `postgresql+asyncpg://...`).
- **Pinata IPFS (`PINATA_JWT`)**: Create a free account at [Pinata](https://app.pinata.cloud/), go to **API Keys → New Key** (enable `pinFileToIPFS`), and copy the **JWT**.
- **Generate Secrets** locally once:
  ```bash
  python -c "import secrets, os, base64; print('JWT_SECRET=' + secrets.token_urlsafe(48)); print('MASTER_ENCRYPTION_KEY=' + base64.b64encode(os.urandom(32)).decode())"
  ```

---

## Step 3: Deploy FastAPI Backend & Map `etheros-api.spal0146.com`

Connect `pal-0146/etheros-app` to **Render** (uses root `render.yaml` automatically) or **Railway** (uses `backend/Dockerfile` + `backend/railway.json`):

- **Root Directory**: `backend`
- **Build Command**: `pip install --upgrade pip && pip install -r requirements.txt`
- **Start Command** *(note `app.main:app`, not `main:app`)*:
  ```bash
  uvicorn app.main:app --host 0.0.0.0 --port $PORT --proxy-headers --forwarded-allow-ips="*"
  ```
- **Health Check Path**: `/api/health`

### Backend Environment Variables
| Variable | Production Value |
| :--- | :--- |
| `APP_ENV` | `production` |
| `CORS_ORIGINS` | `https://etheros.spal0146.com` |
| `SIWE_DOMAINS` | `etheros.spal0146.com` |
| `DATABASE_URL` | `postgresql://...` *(your Neon / Supabase / Render / Railway Postgres URL)* |
| `JWT_SECRET` | *(48+ char random secret from Step 2)* |
| `MASTER_ENCRYPTION_KEY` | *(32-byte base64 or 64-char hex key from Step 2)* |
| `IPFS_PROVIDER` | `pinata` |
| `PINATA_JWT` | *(your Pinata JWT)* |
| `PINATA_GATEWAY_URL` | `https://gateway.pinata.cloud` *(or your dedicated Pinata gateway URL)* |
| `CHAIN_ID` | `11155111` |
| `RPC_URL` | `https://ethereum-sepolia-rpc.publicnode.com` *(or Alchemy/Infura Sepolia URL)* |
| `VAULT_ADDRESS` | `0x...` *(your Sepolia contract address from Step 1)* |

### Custom Subdomain DNS (`etheros-api.spal0146.com`)
1. In your backend host's **Custom Domains** settings, add `etheros-api.spal0146.com` and copy the `CNAME` target it gives you (e.g., `xxx.onrender.com` or `xxx.up.railway.app`).
2. In **Vercel Dashboard → Domains → `spal0146.com` → DNS Records**, add:
   - **Type**: `CNAME`
   - **Name**: `etheros-api`
   - **Value**: `<target hostname from Render/Railway>`
3. Verify in browser:
   - `https://etheros-api.spal0146.com/` → JSON service status
   - `https://etheros-api.spal0146.com/docs` → Interactive FastAPI Swagger UI
   - `https://etheros-api.spal0146.com/api/health` → `"status": "ok"`

---

## Step 4: Configure Frontend on Vercel (`etheros.spal0146.com`)

In **Vercel Project → Settings**:
- **Root Directory**: `frontend`
- **Environment Variables**:

| Variable | Production Value |
| :--- | :--- |
| `NEXT_PUBLIC_API_URL` | `https://etheros-api.spal0146.com` |
| `NEXT_PUBLIC_DEFAULT_CHAIN` | `sepolia` |
| `NEXT_PUBLIC_VAULT_ADDRESS` | `0x...` *(same Sepolia contract address from Step 1)* |
| `NEXT_PUBLIC_SEPOLIA_RPC_URL` | `https://ethereum-sepolia-rpc.publicnode.com` |
| `NEXT_PUBLIC_WALLETCONNECT_PROJECT_ID` | *(optional — WalletConnect Cloud ID if you want mobile QR wallets)* |

Click **Deployments → Redeploy** on Vercel (since `NEXT_PUBLIC_*` variables are baked in at build time).

Reload `https://etheros.spal0146.com` — the top-right status pill will turn **green (`IPFS: pinata`)**, wallet onboarding will default to **Ethereum Sepolia**, and SIWE + IPFS uploads + on-chain publishing will work end-to-end.
