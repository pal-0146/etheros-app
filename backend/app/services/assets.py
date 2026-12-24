"""Persistence logic shared by the indexer and API: upserting assets and applying events."""

from __future__ import annotations

import logging
from datetime import UTC, datetime

from eth_utils import to_checksum_address
from sqlalchemy import delete, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.db.models import AccessGrant, ActivityEvent, Asset, Upload
from app.services.chain import ChainAsset, ChainClient, ChainEvent

logger = logging.getLogger("etheros.assets")

ASSET_EVENTS = {
    "AssetPublished",
    "AssetUpdated",
    "AssetStatusChanged",
    "AccessPurchased",
    "AccessGranted",
    "AccessRevoked",
}
TRACKED_EVENTS = ASSET_EVENTS | {"Withdrawal"}


def _ts(seconds: int) -> datetime:
    return datetime.fromtimestamp(seconds, tz=UTC)


async def upsert_asset(session: AsyncSession, chain_asset: ChainAsset) -> Asset:
    filename = await session.scalar(select(Upload.filename).where(Upload.cid == chain_asset.cid))
    asset = await session.get(Asset, chain_asset.id)
    is_new = asset is None
    if asset is None:
        asset = Asset(id=chain_asset.id)
    asset.owner = chain_asset.owner
    asset.cid = chain_asset.cid
    asset.content_hash = chain_asset.content_hash
    asset.title = chain_asset.title
    asset.description = chain_asset.description
    asset.mime_type = chain_asset.mime_type
    asset.file_size = chain_asset.file_size
    asset.visibility = chain_asset.visibility
    asset.delivery_mode = chain_asset.delivery_mode
    asset.price_wei = str(chain_asset.price_wei)
    asset.encrypted = chain_asset.encrypted
    asset.active = chain_asset.active
    asset.access_count = chain_asset.access_count
    asset.filename = filename or asset.filename
    asset.chain_created_at = _ts(chain_asset.created_at)
    asset.chain_updated_at = _ts(chain_asset.updated_at)
    if is_new:
        session.add(asset)
    await session.flush()
    return asset


async def refresh_asset(session: AsyncSession, chain: ChainClient, asset_id: int) -> Asset | None:
    chain_asset = await chain.get_asset(asset_id)
    if chain_asset is None:
        return None
    return await upsert_asset(session, chain_asset)


async def _set_grant(session: AsyncSession, asset_id: int, account: str, kind: str) -> None:
    grant = await session.scalar(
        select(AccessGrant).where(AccessGrant.asset_id == asset_id, AccessGrant.account == account)
    )
    if grant is None:
        session.add(AccessGrant(asset_id=asset_id, account=account, kind=kind))
    elif not (grant.kind == "purchased" and kind == "granted"):
        grant.kind = kind


async def apply_event(session: AsyncSession, chain: ChainClient, event: ChainEvent) -> bool:
    """Apply one decoded contract event. Idempotent: replays are ignored. Returns True if new."""
    if event.name not in TRACKED_EVENTS:
        return False
    exists = await session.scalar(
        select(ActivityEvent.id).where(
            ActivityEvent.tx_hash == event.tx_hash, ActivityEvent.log_index == event.log_index
        )
    )
    if exists:
        return False

    args = event.args
    asset_id = int(args["id"]) if "id" in args else None
    actor = counterparty = amount = None
    match event.name:
        case "AssetPublished":
            actor = args["owner"]
            amount = args["price"]
        case "AssetUpdated":
            amount = args["price"]
        case "AccessPurchased":
            actor, counterparty, amount = args["buyer"], args["owner"], args["price"]
        case "AccessGranted" | "AccessRevoked":
            actor, counterparty = args["owner"], args["grantee"]
        case "Withdrawal":
            actor, amount = args["account"], args["amount"]

    if asset_id is not None and event.name in ASSET_EVENTS:
        asset = await refresh_asset(session, chain, asset_id)
        if asset is not None and event.name == "AssetStatusChanged":
            actor = asset.owner
        if asset is not None and event.name == "AssetUpdated":
            actor = asset.owner

    if asset_id is not None and await session.get(Asset, asset_id) is not None:
        if event.name == "AccessPurchased":
            await _set_grant(session, asset_id, to_checksum_address(args["buyer"]), "purchased")
        elif event.name == "AccessGranted":
            await _set_grant(session, asset_id, to_checksum_address(args["grantee"]), "granted")
        elif event.name == "AccessRevoked":
            await session.execute(
                delete(AccessGrant).where(
                    AccessGrant.asset_id == asset_id,
                    AccessGrant.account == to_checksum_address(args["grantee"]),
                    AccessGrant.kind == "granted",
                )
            )

    occurred_at = _ts(await chain.block_timestamp(event.block_number))
    session.add(
        ActivityEvent(
            event_type=event.name,
            asset_id=asset_id,
            actor=to_checksum_address(actor) if actor else None,
            counterparty=to_checksum_address(counterparty) if counterparty else None,
            amount_wei=str(amount) if amount is not None else None,
            block_number=event.block_number,
            tx_hash=event.tx_hash,
            log_index=event.log_index,
            occurred_at=occurred_at,
        )
    )
    await session.flush()
    return True
