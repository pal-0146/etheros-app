"""Application settings loaded from environment variables / `.env`."""

from __future__ import annotations

import base64
import json
import logging
import os
import tempfile
from functools import lru_cache
from pathlib import Path
from typing import Annotated, Literal
from urllib.parse import urlparse

from pydantic import AliasChoices, Field, field_validator
from pydantic_settings import BaseSettings, NoDecode, SettingsConfigDict

logger = logging.getLogger("etheros.config")

BACKEND_DIR = Path(__file__).resolve().parents[2]
IS_SERVERLESS = bool(os.getenv("VERCEL") or os.getenv("AWS_LAMBDA_FUNCTION_NAME"))
RUNTIME_DIR = (Path(tempfile.gettempdir()) / "etheros") if IS_SERVERLESS else BACKEND_DIR
SQLITE_FALLBACK_URL = f"sqlite+aiosqlite:///{(RUNTIME_DIR / 'etheros.db').as_posix()}"
DEV_JWT_SECRET = "dev-insecure-jwt-secret-change-me-0123456789"  # noqa: S105 - dev-only default


class Settings(BaseSettings):
    model_config = SettingsConfigDict(env_file=".env", env_file_encoding="utf-8", extra="ignore")

    # --- App -------------------------------------------------------------
    app_env: Literal["development", "test", "production"] = "development"
    log_level: str = "INFO"
    cors_origins: Annotated[list[str], NoDecode] = Field(
        default_factory=lambda: [
            "https://etheros.spal0146.com",
            "http://localhost:3000",
            "http://127.0.0.1:3000",
        ]
    )
    max_upload_mb: int = 100

    # --- Database (PostgreSQL first, SQLite dev fallback) ----------------
    database_url: str = Field(
        default="",
        validation_alias=AliasChoices("DATABASE_URL", "POSTGRES_URL"),
    )

    # --- Auth (SIWE + JWT) ----------------------------------------------
    jwt_secret: str = DEV_JWT_SECRET
    jwt_expires_minutes: int = 60 * 24
    siwe_domains: Annotated[list[str], NoDecode] = Field(
        default_factory=lambda: [
            "etheros.spal0146.com",
            "localhost:3000",
            "127.0.0.1:3000",
        ]
    )
    siwe_nonce_ttl_seconds: int = 600

    # --- Encryption -----------------------------------------------------
    # base64-encoded 32-byte key used to wrap per-file AES-256-GCM data keys.
    master_encryption_key: str = ""

    # --- IPFS -------------------------------------------------------------
    ipfs_provider: Literal["local", "kubo", "pinata"] = "local"
    local_ipfs_dir: str = Field(default_factory=lambda: str(RUNTIME_DIR / ".ipfs-local"))
    kubo_api_url: str = "http://127.0.0.1:5001"
    pinata_jwt: str = ""
    pinata_api_url: str = "https://api.pinata.cloud"
    pinata_gateway_url: str = "https://gateway.pinata.cloud"
    pinata_gateway_token: str = ""
    public_gateway_url: str = "https://ipfs.io"

    # --- Ethereum ----------------------------------------------------------
    rpc_url: str = Field(
        default_factory=lambda: (
            "https://ethereum-sepolia-rpc.publicnode.com" if IS_SERVERLESS else "http://127.0.0.1:8545"
        )
    )
    chain_id: int = Field(default_factory=lambda: 11155111 if IS_SERVERLESS else 31337)
    vault_address: str = ""
    indexer_enabled: bool = Field(default_factory=lambda: not IS_SERVERLESS)
    indexer_poll_seconds: float = 4.0
    indexer_batch_blocks: int = 2_000
    indexer_confirmations: int = 0
    indexer_start_block: int | None = None

    # --- Compute-to-Data (Distributed Workers) -----------------------------
    compute_provider: Literal["local_pool", "docker", "bacalhau", "modal"] = "local_pool"
    compute_workers: int = 3
    compute_timeout_seconds: int = 30
    compute_max_output_mb: int = 2
    compute_docker_image: str = "python:3.12-slim"
    compute_memory_mb: int = 512
    compute_remote_url: str = ""
    compute_remote_token: str = ""

    @field_validator("cors_origins", "siwe_domains", mode="before")
    @classmethod
    def _split_csv(cls, value: object) -> object:
        if isinstance(value, str):
            stripped = value.strip()
            if not stripped:
                return []
            items = json.loads(stripped) if stripped.startswith("[") else stripped.split(",")
            return [str(item).strip().rstrip("/") for item in items if str(item).strip()]
        if isinstance(value, list):
            return [str(item).strip().rstrip("/") for item in value if str(item).strip()]
        return value

    @field_validator("indexer_start_block", mode="before")
    @classmethod
    def _empty_to_none(cls, value: object) -> object:
        return None if value == "" else value

    # --- Derived ------------------------------------------------------------
    @property
    def is_production(self) -> bool:
        return self.app_env == "production"

    @property
    def resolved_database_url(self) -> str:
        """Normalise DATABASE_URL to an async driver; fall back to SQLite for local dev."""
        url = self.database_url.strip()
        if not url:
            return SQLITE_FALLBACK_URL
        if url.startswith("postgres://"):
            url = "postgresql://" + url[len("postgres://") :]
        if url.startswith("postgresql://"):
            url = "postgresql+asyncpg://" + url[len("postgresql://") :]
        if url.startswith("sqlite:///"):
            url = "sqlite+aiosqlite:///" + url[len("sqlite:///") :]
        return url

    @property
    def effective_siwe_domains(self) -> list[str]:
        """Allowed SIWE domains, automatically including hostnames from CORS_ORIGINS."""
        domains = list(self.siwe_domains)
        for origin in self.cors_origins:
            host = urlparse(origin).netloc if "://" in origin else origin
            if host and host not in domains:
                domains.append(host)
        return domains

    @property
    def max_upload_bytes(self) -> int:
        return self.max_upload_mb * 1024 * 1024

    def master_key_bytes(self) -> bytes | None:
        raw = self.master_encryption_key.strip()
        if not raw:
            return None
        if len(raw) == 64:
            try:
                return bytes.fromhex(raw)
            except ValueError:
                pass
        key = base64.b64decode(raw)
        if len(key) != 32:
            raise ValueError("MASTER_ENCRYPTION_KEY must be 32-byte base64 or 64-char hex")
        return key

    def validate_for_runtime(self) -> None:
        """Fail fast on insecure production config; warn in development."""
        if self.is_production:
            problems = []
            if self.jwt_secret == DEV_JWT_SECRET or len(self.jwt_secret) < 32:
                problems.append("JWT_SECRET must be set to a random value of at least 32 characters")
            if not self.master_encryption_key:
                problems.append("MASTER_ENCRYPTION_KEY must be set")
            if not self.database_url.startswith(("postgres", "postgresql")):
                problems.append("DATABASE_URL must point to PostgreSQL in production")
            if self.ipfs_provider == "local":
                problems.append("IPFS_PROVIDER=local is for development only; use kubo or pinata")
            if problems:
                raise RuntimeError("Invalid production configuration:\n- " + "\n- ".join(problems))
        else:
            if not self.database_url:
                logger.warning("DATABASE_URL not set - using SQLite dev fallback at %s", SQLITE_FALLBACK_URL)
            if self.jwt_secret == DEV_JWT_SECRET:
                logger.warning("Using the insecure development JWT secret")
        self.master_key_bytes()  # validates format


@lru_cache
def get_settings() -> Settings:
    return Settings()
