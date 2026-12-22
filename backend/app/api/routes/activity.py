from __future__ import annotations

from eth_utils import is_address, to_checksum_address
from fastapi import APIRouter, HTTPException, Query, status
from sqlalchemy import or_, select

from app.api.deps import SessionDep
from app.api.schemas import ActivityOut
from app.db.models import ActivityEvent
from app.db.session import as_utc

router = APIRouter(prefix="/activity", tags=["activity"])


@router.get("", response_model=list[ActivityOut])
async def list_activity(
    session: SessionDep,
    asset_id: int | None = Query(default=None),
    address: str | None = Query(default=None),
    limit: int = Query(default=30, ge=1, le=100),
) -> list[ActivityOut]:
    stmt = select(ActivityEvent)
    if asset_id is not None:
        stmt = stmt.where(ActivityEvent.asset_id == asset_id)
    if address is not None:
        if not is_address(address):
            raise HTTPException(status.HTTP_400_BAD_REQUEST, "Invalid Ethereum address")
        checksum = to_checksum_address(address)
        stmt = stmt.where(or_(ActivityEvent.actor == checksum, ActivityEvent.counterparty == checksum))

    stmt = stmt.order_by(ActivityEvent.block_number.desc(), ActivityEvent.log_index.desc()).limit(limit)
    rows = (await session.scalars(stmt)).all()
    return [
        ActivityOut(
            id=r.id,
            event_type=r.event_type,
            asset_id=r.asset_id,
            actor=r.actor,
            counterparty=r.counterparty,
            amount_wei=r.amount_wei,
            block_number=r.block_number,
            tx_hash=r.tx_hash,
            occurred_at=as_utc(r.occurred_at),
        )
        for r in rows
    ]
