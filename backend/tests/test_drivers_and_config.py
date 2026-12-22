from __future__ import annotations

import json
from pathlib import Path

import httpx
import pytest

from app.core.config import BACKEND_DIR, Settings
from app.db.session import prepare_database_url
from app.services.cid import cid_v1_raw
from app.services.ipfs import IPFSError, IPFSNotFound, KuboIPFSStorage, LocalIPFSStorage, PinataIPFSStorage


def test_dotenv_example_loads_cleanly() -> None:
    cfg = Settings(_env_file=BACKEND_DIR / ".env.example")
    assert "https://etheros.spal0146.com" in cfg.cors_origins
    assert "http://localhost:3000" in cfg.cors_origins
    assert "etheros.spal0146.com" in cfg.effective_siwe_domains
    assert cfg.indexer_start_block is None

    # Trailing slash on CORS_ORIGINS is stripped and auto-added to effective_siwe_domains
    prod_cors = Settings(cors_origins="https://etheros.spal0146.com/", siwe_domains="")  # type: ignore[arg-type]
    assert prod_cors.cors_origins == ["https://etheros.spal0146.com"]
    assert "etheros.spal0146.com" in prod_cors.effective_siwe_domains

    # 64-char hex MASTER_ENCRYPTION_KEY is also accepted
    hex_key = "ab" * 32
    assert len(Settings(master_encryption_key=hex_key).master_key_bytes() or b"") == 32


def test_database_url_resolution_and_prod_guardrails() -> None:
    # Default dev fallback is SQLite
    dev = Settings(database_url="")
    assert dev.resolved_database_url.startswith("sqlite+aiosqlite:///")

    # Postgres schemes normalize to asyncpg
    pg1 = Settings(database_url="postgres://u:p@db:5432/etheros")
    assert pg1.resolved_database_url == "postgresql+asyncpg://u:p@db:5432/etheros"

    pg2 = Settings(database_url="postgresql://u:p@db:5432/etheros")
    assert pg2.resolved_database_url == "postgresql+asyncpg://u:p@db:5432/etheros"

    # Production requires PostgreSQL, strong JWT secret, master key and non-local IPFS
    bad_prod = Settings(app_env="production")
    with pytest.raises(RuntimeError, match="Invalid production configuration"):
        bad_prod.validate_for_runtime()

    # Neon & Supabase pooler query params are sanitized for asyncpg
    neon_cfg = Settings(
        database_url="postgresql://u:p@ep-cool-pooler.us-east-1.aws.neon.tech/neondb?sslmode=require&channel_binding=require"
    )
    clean_url, connect_args = prepare_database_url(neon_cfg.resolved_database_url)
    assert "sslmode" not in clean_url and "channel_binding" not in clean_url
    assert connect_args["ssl"] == "require"
    assert connect_args["statement_cache_size"] == 0


async def test_local_ipfs_detects_tampering(tmp_path: Path) -> None:
    store = LocalIPFSStorage(tmp_path / "ipfs", "https://ipfs.io")
    cid = await store.add(b"authentic payload", "a.txt")
    assert await store.cat(cid) == b"authentic payload"

    # Tamper with stored file on disk
    (tmp_path / "ipfs" / cid).write_bytes(b"corrupted payload")
    with pytest.raises(IPFSError, match="corruption"):
        await store.cat(cid)

    with pytest.raises(IPFSNotFound):
        await store.cat(cid_v1_raw(b"missing"))


async def test_kubo_driver_roundtrip() -> None:
    stored: dict[str, bytes] = {}

    def handler(request: httpx.Request) -> httpx.Response:
        if request.url.path == "/api/v0/version":
            return httpx.Response(200, json={"Version": "0.32.0"})
        if request.url.path == "/api/v0/add":
            cid = cid_v1_raw(b"kubo-file")
            stored[cid] = b"kubo-file"
            return httpx.Response(200, text=json.dumps({"Name": "f.txt", "Hash": cid}) + "\n")
        if request.url.path == "/api/v0/cat":
            arg = request.url.params["arg"]
            if arg not in stored:
                return httpx.Response(500, text="block not found")
            return httpx.Response(200, content=stored[arg])
        return httpx.Response(404)

    http = httpx.AsyncClient(transport=httpx.MockTransport(handler))
    kubo = KuboIPFSStorage("http://kubo.local:5001", "https://ipfs.io", client=http)
    assert await kubo.health() is True
    cid = await kubo.add(b"kubo-file", "f.txt")
    assert await kubo.cat(cid) == b"kubo-file"
    with pytest.raises(IPFSNotFound):
        await kubo.cat(cid_v1_raw(b"unknown"))
    await kubo.aclose()


async def test_pinata_driver_roundtrip() -> None:
    stored: dict[str, bytes] = {}

    def handler(request: httpx.Request) -> httpx.Response:
        if request.url.path == "/data/testAuthentication":
            return httpx.Response(200, json={"message": "Congratulations!"})
        if request.url.path == "/pinning/pinFileToIPFS":
            cid = cid_v1_raw(b"pinata-file")
            stored[cid] = b"pinata-file"
            return httpx.Response(200, json={"IpfsHash": cid})
        if request.url.path.startswith("/ipfs/"):
            cid = request.url.path.removeprefix("/ipfs/")
            if cid not in stored:
                return httpx.Response(404)
            return httpx.Response(200, content=stored[cid])
        return httpx.Response(404)

    http = httpx.AsyncClient(transport=httpx.MockTransport(handler))
    pinata = PinataIPFSStorage(
        "jwt-token", "https://api.pinata.cloud", "https://gw.pinata.cloud", client=http
    )
    assert await pinata.health() is True
    cid = await pinata.add(b"pinata-file", "f.txt")
    assert await pinata.cat(cid) == b"pinata-file"
    with pytest.raises(IPFSNotFound):
        await pinata.cat(cid_v1_raw(b"unknown"))
    await pinata.aclose()
