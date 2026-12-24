"""Async SQLAlchemy engine/session management."""

from __future__ import annotations

from collections.abc import AsyncIterator
from datetime import UTC, datetime
from pathlib import Path
from urllib.parse import parse_qsl, urlencode, urlsplit, urlunsplit

from sqlalchemy import event, text
from sqlalchemy.ext.asyncio import AsyncEngine, AsyncSession, async_sessionmaker, create_async_engine
from sqlalchemy.pool import NullPool

from app.core.config import IS_SERVERLESS
from app.db.models import Base

_STRIP_ASYNCPG_PARAMS = {"sslmode", "channel_binding", "pgbouncer", "options"}


def prepare_database_url(url: str) -> tuple[str, dict]:
    """Sanitize libpq query params (Neon/Supabase/Vercel Postgres) into asyncpg connect_args."""
    if url.startswith("sqlite"):
        return url, {"check_same_thread": False}

    parts = urlsplit(url)
    kept: list[tuple[str, str]] = []
    ssl_required = (parts.hostname or "").endswith((".neon.tech", ".supabase.co", ".supabase.com"))

    for key, val in parse_qsl(parts.query, keep_blank_values=True):
        lower_k = key.lower()
        if lower_k == "sslmode":
            if val.lower() not in ("disable", "allow"):
                ssl_required = True
            continue
        if lower_k in _STRIP_ASYNCPG_PARAMS:
            continue
        kept.append((key, val))

    clean_url = urlunsplit((parts.scheme, parts.netloc, parts.path, urlencode(kept), parts.fragment))
    connect_args: dict = {}
    if ssl_required:
        connect_args["ssl"] = "require"
    if IS_SERVERLESS or "-pooler." in (parts.hostname or "") or parts.port == 6543:
        connect_args["statement_cache_size"] = 0
    return clean_url, connect_args


class Database:
    def __init__(self, url: str) -> None:
        self.is_sqlite = url.startswith("sqlite")
        clean_url, connect_args = prepare_database_url(url)
        self.url = clean_url
        kwargs: dict = {}
        if connect_args:
            kwargs["connect_args"] = connect_args
        if self.is_sqlite:
            sqlite_path = clean_url.split("///", 1)[-1]
            if sqlite_path and sqlite_path != ":memory:":
                Path(sqlite_path).parent.mkdir(parents=True, exist_ok=True)
        elif IS_SERVERLESS:
            kwargs["poolclass"] = NullPool
        else:
            kwargs["pool_pre_ping"] = True
        self.engine: AsyncEngine = create_async_engine(clean_url, **kwargs)
        if self.is_sqlite:
            event.listen(self.engine.sync_engine, "connect", _sqlite_pragmas)
        self.sessionmaker = async_sessionmaker(self.engine, expire_on_commit=False)

    async def create_all(self) -> None:
        async with self.engine.begin() as conn:
            await conn.run_sync(Base.metadata.create_all)
            if self.is_sqlite:
                rows = (await conn.execute(text("PRAGMA table_info(assets)"))).fetchall()
                if "delivery_mode" not in {row[1] for row in rows}:
                    await conn.execute(
                        text(
                            "ALTER TABLE assets ADD COLUMN delivery_mode "
                            "VARCHAR(20) NOT NULL DEFAULT 'downloadable'"
                        )
                    )
            else:
                await conn.execute(
                    text(
                        "ALTER TABLE assets ADD COLUMN IF NOT EXISTS "
                        "delivery_mode VARCHAR(20) NOT NULL DEFAULT 'downloadable'"
                    )
                )

    async def drop_all(self) -> None:
        async with self.engine.begin() as conn:
            await conn.run_sync(Base.metadata.drop_all)

    async def session(self) -> AsyncIterator[AsyncSession]:
        async with self.sessionmaker() as session:
            yield session

    async def dispose(self) -> None:
        await self.engine.dispose()

    @property
    def dialect(self) -> str:
        return self.engine.dialect.name


def _sqlite_pragmas(dbapi_connection, _record) -> None:  # pragma: no cover - driver hook
    cursor = dbapi_connection.cursor()
    cursor.execute("PRAGMA foreign_keys=ON")
    cursor.execute("PRAGMA journal_mode=WAL")
    cursor.close()


def as_utc(value: datetime) -> datetime:
    """SQLite returns naive datetimes; normalise everything to aware UTC."""
    return value.replace(tzinfo=UTC) if value.tzinfo is None else value.astimezone(UTC)
