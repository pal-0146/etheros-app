from __future__ import annotations

from eth_utils import is_address, to_checksum_address
from fastapi import APIRouter, HTTPException, Query, status
from sqlalchemy import select

from app.api.deps import IndexerDep, IPFSDep, OptionalAddress, OptionalChainDep, SessionDep
from app.api.routes.assets import asset_to_out
from app.api.schemas import VaultOut
from app.db.models import AccessGrant, Asset

router = APIRouter(prefix="/vault", tags=["vault"])


@router.get("", response_model=VaultOut)
async def get_vault(
    session: SessionDep,
    ipfs: IPFSDep,
    chain: OptionalChainDep,
    indexer: IndexerDep,
    caller: OptionalAddress,
    address: str | None = Query(default=None, description="Wallet address (defaults to SIWE session)"),
) -> VaultOut:
    if indexer is not None:
        await indexer.sync_if_stale()
    target = address or caller
    if not target:
        raise HTTPException(
            status.HTTP_401_UNAUTHORIZED,
            "Sign in with Ethereum or provide ?address=0x...",
            headers={"WWW-Authenticate": "Bearer"},
        )
    if not is_address(target):
        raise HTTPException(status.HTTP_400_BAD_REQUEST, "Invalid Ethereum address")
    checksum = to_checksum_address(target)

    owned_rows = (
        await session.scalars(select(Asset).where(Asset.owner == checksum).order_by(Asset.id.desc()))
    ).all()

    shared_rows = (
        await session.scalars(
            select(Asset)
            .join(AccessGrant, AccessGrant.asset_id == Asset.id)
            .where(AccessGrant.account == checksum, AccessGrant.kind == "granted", Asset.active.is_(True))
            .order_by(Asset.id.desc())
        )
    ).all()

    purchased_rows = (
        await session.scalars(
            select(Asset)
            .join(AccessGrant, AccessGrant.asset_id == Asset.id)
            .where(AccessGrant.account == checksum, AccessGrant.kind == "purchased")
            .order_by(Asset.id.desc())
        )
    ).all()

    pending_wei = 0
    if chain is not None and await chain.is_connected():
        try:
            pending_wei = await chain.pending_withdrawals(checksum)
        except Exception:
            pending_wei = 0

    return VaultOut(
        address=checksum,
        owned=[asset_to_out(a, ipfs) for a in owned_rows],
        shared=[asset_to_out(a, ipfs) for a in shared_rows],
        purchased=[asset_to_out(a, ipfs) for a in purchased_rows],
        pending_withdrawals_wei=str(pending_wei),
    )
