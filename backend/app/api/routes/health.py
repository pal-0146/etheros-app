from __future__ import annotations

from fastapi import APIRouter, Request
from sqlalchemy import func, select, text

from app import __version__
from app.api.deps import IndexerDep, IPFSDep, OptionalChainDep, SessionDep, SettingsDep
from app.api.schemas import ChainHealth, ComponentHealth, HealthOut, StatsOut
from app.db.models import ActivityEvent, Asset

router = APIRouter(tags=["system"])


@router.get("/health", response_model=HealthOut)
async def health(
    request: Request,
    session: SessionDep,
    settings: SettingsDep,
    ipfs: IPFSDep,
    chain: OptionalChainDep,
    indexer: IndexerDep,
) -> HealthOut:
    db_ok = True
    db_detail: str | None = request.app.state.db.dialect
    try:
        await session.execute(text("SELECT 1"))
    except Exception as exc:  # pragma: no cover - defensive
        db_ok = False
        db_detail = str(exc)

    ipfs_ok = await ipfs.health()

    chain_ok = False
    latest_block: int | None = None
    vault_address: str | None = chain.info.address if chain else None
    if chain is not None:
        chain_ok = await chain.is_connected()
        if chain_ok:
            try:
                latest_block = await chain.block_number()
            except Exception:
                chain_ok = False

    overall = "ok" if (db_ok and ipfs_ok) else "degraded"
    return HealthOut(
        status=overall,
        version=__version__,
        environment=settings.app_env,
        database=ComponentHealth(ok=db_ok, detail=db_detail),
        ipfs=ComponentHealth(ok=ipfs_ok, detail=ipfs.name),
        ipfs_provider=ipfs.name,
        chain=ChainHealth(
            ok=chain_ok,
            chain_id=chain.info.chain_id if chain else settings.chain_id,
            vault_address=vault_address,
            latest_block=latest_block,
            indexed_block=indexer.last_block if indexer else None,
            indexer_error=indexer.last_error if indexer else None,
        ),
    )


@router.get("/stats", response_model=StatsOut)
async def stats(session: SessionDep) -> StatsOut:
    total_assets = int(await session.scalar(select(func.count(Asset.id))) or 0)
    active_assets = int(await session.scalar(select(func.count(Asset.id)).where(Asset.active.is_(True))) or 0)
    public_assets = int(
        await session.scalar(
            select(func.count(Asset.id)).where(Asset.active.is_(True), Asset.visibility == "public")
        )
        or 0
    )
    paid_assets = int(
        await session.scalar(
            select(func.count(Asset.id)).where(Asset.active.is_(True), Asset.visibility == "paid")
        )
        or 0
    )
    private_assets = int(
        await session.scalar(
            select(func.count(Asset.id)).where(Asset.active.is_(True), Asset.visibility == "private")
        )
        or 0
    )
    unique_owners = int(await session.scalar(select(func.count(func.distinct(Asset.owner)))) or 0)
    total_events = int(await session.scalar(select(func.count(ActivityEvent.id))) or 0)
    return StatsOut(
        total_assets=total_assets,
        active_assets=active_assets,
        public_assets=public_assets,
        paid_assets=paid_assets,
        private_assets=private_assets,
        unique_owners=unique_owners,
        total_events=total_events,
    )
