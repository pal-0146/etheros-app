# Etheros Backend (`v1.0.0`)

FastAPI service providing:

- **SIWE (EIP-4361) authentication** → JWT bearer tokens (`/api/auth/*`)
- **Pluggable IPFS storage** (`local` CIDv1 dev store, `kubo` HTTP RPC, `pinata` pinning API)
- **AES-256-GCM envelope encryption** for Paid and Private data assets
- **Ethereum indexer & live `hasAccess` verification** via `web3.py`
- **PostgreSQL-first persistence** (`asyncpg`) with automatic **SQLite** dev fallback (`aiosqlite`)

## Quick Start

```bash
cd backend
python -m venv .venv
# Windows: .venv\Scripts\activate | macOS/Linux: source .venv/bin/activate
pip install -r requirements-dev.txt
uvicorn app.main:app --reload --port 8000
```

Interactive OpenAPI docs: `http://localhost:8000/docs`

## Testing & Linting

```bash
pytest -v
ruff check .
```
