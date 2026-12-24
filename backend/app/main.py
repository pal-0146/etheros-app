"""Etheros FastAPI application entrypoint and lifespan wiring."""

from __future__ import annotations

import asyncio
import logging
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager

from fastapi import FastAPI, Request, Response
from fastapi.middleware.cors import CORSMiddleware

from app import __version__
from app.api.routes import activity, assets, auth, compute, health, ipfs, vault
from app.contracts import resolve_deployment
from app.core.config import IS_SERVERLESS, RUNTIME_DIR, Settings, get_settings
from app.db.session import Database
from app.services.chain import ChainClient, Web3ChainClient
from app.services.compute import build_compute_driver
from app.services.crypto import resolve_master_key
from app.services.indexer import Indexer
from app.services.ipfs import IPFSStorage, build_ipfs_storage

logger = logging.getLogger("etheros.app")


def create_app(
    settings: Settings | None = None,
    *,
    db_override: Database | None = None,
    ipfs_override: IPFSStorage | None = None,
    chain_override: ChainClient | None = None,
    start_indexer: bool | None = None,
) -> FastAPI:
    cfg = settings or get_settings()
    logging.basicConfig(
        level=getattr(logging, cfg.log_level.upper(), logging.INFO),
        format="%(asctime)s %(levelname)s [%(name)s] %(message)s",
    )
    init_lock = asyncio.Lock()

    async def ensure_initialized(app: FastAPI) -> None:
        if getattr(app.state, "initialized", False):
            return
        async with init_lock:
            if getattr(app.state, "initialized", False):
                return
            try:
                cfg.validate_for_runtime()
            except RuntimeError as exc:
                if not IS_SERVERLESS:
                    raise
                logger.error("Serverless startup warning (using fallback where needed): %s", exc)

            RUNTIME_DIR.mkdir(parents=True, exist_ok=True)
            db = db_override or Database(cfg.resolved_database_url)
            await db.create_all()

            ipfs_storage = ipfs_override or build_ipfs_storage(cfg)
            master_key = resolve_master_key(
                cfg.master_key_bytes(),
                RUNTIME_DIR / ".master.key",
                allow_generate=not cfg.is_production or IS_SERVERLESS,
            )

            chain: ChainClient | None = chain_override
            if chain is None:
                vault_addr, deploy_block = resolve_deployment(cfg.chain_id, cfg.vault_address)
                if vault_addr:
                    chain = Web3ChainClient(cfg.rpc_url, vault_addr, cfg.chain_id, deploy_block=deploy_block)
                else:
                    logger.warning("No EtherosDataVault deployment configured for chain_id=%s", cfg.chain_id)

            indexer: Indexer | None = None
            if chain is not None:
                indexer = Indexer(
                    chain,
                    db.sessionmaker,
                    start_block=cfg.indexer_start_block,
                    batch_blocks=cfg.indexer_batch_blocks,
                    confirmations=cfg.indexer_confirmations,
                    poll_seconds=cfg.indexer_poll_seconds,
                )
                should_run = (
                    (cfg.indexer_enabled and not IS_SERVERLESS) if start_indexer is None else start_indexer
                )
                if should_run:
                    indexer.start()

            app.state.settings = cfg
            app.state.db = db
            app.state.ipfs = ipfs_storage
            app.state.compute = build_compute_driver(cfg)
            app.state.master_key = master_key
            app.state.chain = chain
            app.state.indexer = indexer
            app.state.initialized = True

    @asynccontextmanager
    async def lifespan(app: FastAPI) -> AsyncIterator[None]:
        await ensure_initialized(app)
        try:
            yield
        finally:
            indexer: Indexer | None = getattr(app.state, "indexer", None)
            chain: ChainClient | None = getattr(app.state, "chain", None)
            ipfs_storage: IPFSStorage | None = getattr(app.state, "ipfs", None)
            db: Database | None = getattr(app.state, "db", None)
            if indexer is not None:
                await indexer.stop()
            if chain_override is None and chain is not None:
                await chain.aclose()
            if ipfs_override is None and ipfs_storage is not None:
                await ipfs_storage.aclose()
            if db_override is None and db is not None:
                await db.dispose()
            app.state.initialized = False

    application = FastAPI(
        title="Etheros API",
        description=(
            "Decentralized data-sharing backend: SIWE auth, IPFS pinning, "
            "AES-256-GCM encryption & Ethereum indexer."
        ),
        version=__version__,
        lifespan=lifespan,
    )

    @application.middleware("http")
    async def _lazy_init_middleware(request: Request, call_next) -> Response:
        if not getattr(request.app.state, "initialized", False):
            await ensure_initialized(request.app)
        return await call_next(request)

    application.add_middleware(
        CORSMiddleware,
        allow_origins=cfg.cors_origins,
        allow_credentials=True,
        allow_methods=["*"],
        allow_headers=["*"],
        expose_headers=[
            "Accept-Ranges",
            "Content-Disposition",
            "Content-Range",
            "X-Etheros-CID",
            "X-Etheros-Content-Hash",
            "X-Etheros-Verified",
        ],
    )

    @application.get("/", tags=["system"])
    async def root() -> dict[str, str]:
        return {
            "service": "Etheros API",
            "version": __version__,
            "status": "ok",
            "docs": "/docs",
            "health": "/api/health",
        }

    application.include_router(health.router, prefix="/api")
    application.include_router(auth.router, prefix="/api")
    application.include_router(ipfs.router, prefix="/api")
    application.include_router(assets.router, prefix="/api")
    application.include_router(vault.router, prefix="/api")
    application.include_router(activity.router, prefix="/api")
    application.include_router(compute.router, prefix="/api")

    return application


app = create_app()
