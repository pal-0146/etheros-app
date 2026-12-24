from __future__ import annotations

from urllib.parse import quote

from eth_utils import is_address, to_checksum_address
from fastapi import APIRouter, Header, HTTPException, Query, Response, status
from sqlalchemy import func, or_, select

from app.api.deps import (
    IndexerDep,
    IPFSDep,
    MasterKeyDep,
    OptionalAddress,
    OptionalChainDep,
    SessionDep,
)
from app.api.schemas import AccessKind, AccessOut, AssetOut, AssetPage, GrantOut, VerifyOut, Visibility
from app.db.models import AccessGrant, Asset, Upload
from app.db.session import as_utc
from app.services import crypto
from app.services.assets import refresh_asset
from app.services.cid import normalize_hash, sha256_hex
from app.services.ipfs import IPFSError, IPFSNotFound, IPFSStorage

router = APIRouter(prefix="/assets", tags=["assets"])


def asset_to_out(asset: Asset, ipfs: IPFSStorage) -> AssetOut:
    return AssetOut(
        id=asset.id,
        owner=asset.owner,
        cid=asset.cid,
        content_hash=asset.content_hash,
        title=asset.title,
        description=asset.description,
        mime_type=asset.mime_type,
        file_size=asset.file_size,
        visibility=asset.visibility,  # type: ignore[arg-type]
        delivery_mode=asset.delivery_mode,  # type: ignore[arg-type]
        price_wei=asset.price_wei,
        encrypted=asset.encrypted,
        active=asset.active,
        access_count=asset.access_count,
        filename=asset.filename,
        created_at=as_utc(asset.chain_created_at),
        updated_at=as_utc(asset.chain_updated_at),
        gateway_url=None if asset.encrypted else ipfs.gateway_url(asset.cid),
    )


async def _load_or_sync_asset(
    asset_id: int,
    session: SessionDep,
    chain: OptionalChainDep,
    *,
    force_chain: bool = False,
) -> Asset:
    asset = None if force_chain else await session.get(Asset, asset_id)
    if asset is None and chain is not None:
        asset = await refresh_asset(session, chain, asset_id)
        if asset is not None:
            await session.commit()
    if asset is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, f"Asset {asset_id} not found")
    return asset


async def _resolve_access(
    asset: Asset,
    account: str | None,
    session: SessionDep,
    chain: OptionalChainDep,
) -> tuple[bool, AccessKind]:
    checksum = to_checksum_address(account) if (account and is_address(account)) else None
    if checksum and checksum.lower() == asset.owner.lower():
        return True, "owner"

    if chain is not None and checksum is not None:
        allowed = await chain.has_access(asset.id, checksum)
        if not allowed:
            return False, "none"
        raw_kind = await chain.access_kind(asset.id, checksum)
        if raw_kind in ("purchased", "granted"):
            return True, raw_kind  # type: ignore[return-value]
        return True, "public"

    # Fallback when anonymous or chain RPC is offline: consult indexed state.
    if checksum is not None:
        grant = await session.scalar(
            select(AccessGrant).where(AccessGrant.asset_id == asset.id, AccessGrant.account == checksum)
        )
        if grant is not None:
            if grant.kind == "purchased":
                return True, "purchased"
            if grant.kind == "granted" and asset.active:
                return True, "granted"

    if asset.active and asset.visibility == "public":
        return True, "public"
    return False, "none"


@router.get("", response_model=AssetPage)
async def list_assets(
    session: SessionDep,
    ipfs: IPFSDep,
    indexer: IndexerDep,
    q: str | None = Query(default=None, max_length=120, description="Search title, description, CID or MIME"),
    visibility: Visibility | None = Query(default=None),
    owner: str | None = Query(default=None),
    include_inactive: bool = Query(default=False),
    sort: str = Query(default="newest", pattern="^(newest|oldest|price_asc|price_desc|popular)$"),
    limit: int = Query(default=24, ge=1, le=100),
    offset: int = Query(default=0, ge=0),
) -> AssetPage:
    if indexer is not None:
        await indexer.sync_if_stale()
    stmt = select(Asset)
    count_stmt = select(func.count(Asset.id))

    filters = []
    if not include_inactive:
        filters.append(Asset.active.is_(True))
    if visibility is not None:
        filters.append(Asset.visibility == visibility)
    if owner is not None:
        if not is_address(owner):
            raise HTTPException(status.HTTP_400_BAD_REQUEST, "Invalid owner address")
        filters.append(Asset.owner == to_checksum_address(owner))
    if q:
        needle = f"%{q.strip()}%"
        filters.append(
            or_(
                Asset.title.ilike(needle),
                Asset.description.ilike(needle),
                Asset.cid.ilike(needle),
                Asset.mime_type.ilike(needle),
            )
        )

    if filters:
        stmt = stmt.where(*filters)
        count_stmt = count_stmt.where(*filters)

    if sort == "oldest":
        stmt = stmt.order_by(Asset.id.asc())
    elif sort == "popular":
        stmt = stmt.order_by(Asset.access_count.desc(), Asset.id.desc())
    elif sort == "price_asc":
        stmt = stmt.order_by(func.length(Asset.price_wei).asc(), Asset.price_wei.asc(), Asset.id.desc())
    elif sort == "price_desc":
        stmt = stmt.order_by(func.length(Asset.price_wei).desc(), Asset.price_wei.desc(), Asset.id.desc())
    else:
        stmt = stmt.order_by(Asset.id.desc())

    total = int(await session.scalar(count_stmt) or 0)
    rows = (await session.scalars(stmt.offset(offset).limit(limit))).all()
    return AssetPage(
        items=[asset_to_out(item, ipfs) for item in rows],
        total=total,
        limit=limit,
        offset=offset,
    )


@router.post("/sync")
async def trigger_sync(indexer: IndexerDep) -> dict[str, int | None]:
    """Trigger an immediate indexer pass so newly mined transactions appear right away."""
    if indexer is None:
        return {"applied": 0, "indexedBlock": None}
    applied = await indexer.sync_once()
    return {"applied": applied, "indexedBlock": indexer.last_block}


@router.get("/{asset_id}", response_model=AssetOut)
async def get_asset(
    asset_id: int,
    session: SessionDep,
    ipfs: IPFSDep,
    chain: OptionalChainDep,
    refresh: bool = Query(default=False),
) -> AssetOut:
    asset = await _load_or_sync_asset(asset_id, session, chain, force_chain=refresh)
    return asset_to_out(asset, ipfs)


@router.get("/{asset_id}/access", response_model=AccessOut)
async def check_access(
    asset_id: int,
    session: SessionDep,
    chain: OptionalChainDep,
    caller: OptionalAddress,
    account: str | None = Query(default=None),
) -> AccessOut:
    target = account or caller
    if not target:
        asset = await _load_or_sync_asset(asset_id, session, chain)
        allowed = asset.active and asset.visibility == "public"
        return AccessOut(
            asset_id=asset.id,
            account="0x0000000000000000000000000000000000000000",
            has_access=allowed,
            kind="public" if allowed else "none",
        )
    if not is_address(target):
        raise HTTPException(status.HTTP_400_BAD_REQUEST, "Invalid Ethereum address")
    checksum = to_checksum_address(target)
    asset = await _load_or_sync_asset(asset_id, session, chain)
    allowed, kind = await _resolve_access(asset, checksum, session, chain)
    return AccessOut(asset_id=asset.id, account=checksum, has_access=allowed, kind=kind)


@router.get("/{asset_id}/grants", response_model=list[GrantOut])
async def list_grants(
    asset_id: int,
    session: SessionDep,
    chain: OptionalChainDep,
) -> list[GrantOut]:
    await _load_or_sync_asset(asset_id, session, chain)
    rows = (
        await session.scalars(
            select(AccessGrant)
            .where(AccessGrant.asset_id == asset_id)
            .order_by(AccessGrant.updated_at.desc())
        )
    ).all()
    return [GrantOut(account=r.account, kind=r.kind, updated_at=as_utc(r.updated_at)) for r in rows]  # type: ignore[arg-type]


async def _fetch_and_decrypt(
    asset: Asset,
    session: SessionDep,
    ipfs: IPFSDep,
    master_key: bytes,
) -> bytes:
    try:
        blob = await ipfs.cat(asset.cid)
    except IPFSNotFound as exc:
        raise HTTPException(status.HTTP_404_NOT_FOUND, f"CID {asset.cid} not found on IPFS") from exc
    except IPFSError as exc:
        raise HTTPException(status.HTTP_502_BAD_GATEWAY, str(exc)) from exc

    if not asset.encrypted:
        return blob

    upload = await session.scalar(select(Upload).where(Upload.cid == asset.cid))
    if upload is None or upload.wrapped_key is None:
        raise HTTPException(
            status.HTTP_422_UNPROCESSABLE_ENTITY,
            "Encrypted asset key is not managed by this Etheros node",
        )
    try:
        dek = crypto.unwrap_key(upload.wrapped_key, master_key)
        return crypto.decrypt(blob, dek)
    except crypto.DecryptionError as exc:
        raise HTTPException(status.HTTP_500_INTERNAL_SERVER_ERROR, f"Decryption failed: {exc}") from exc


@router.get("/{asset_id}/verify", response_model=VerifyOut)
async def verify_integrity(
    asset_id: int,
    session: SessionDep,
    ipfs: IPFSDep,
    chain: OptionalChainDep,
    master_key: MasterKeyDep,
    caller: OptionalAddress,
) -> VerifyOut:
    """Fetch the asset from IPFS and compare its SHA-256 against the on-chain `contentHash`."""
    asset = await _load_or_sync_asset(asset_id, session, chain)
    expected = normalize_hash(asset.content_hash)

    if asset.encrypted:
        allowed, _ = await _resolve_access(asset, caller, session, chain)
        if not allowed:
            raise HTTPException(
                status.HTTP_403_FORBIDDEN,
                "Sign in with an authorized wallet to verify encrypted content",
            )

    plaintext = await _fetch_and_decrypt(asset, session, ipfs, master_key)
    actual = sha256_hex(plaintext)
    verified = actual == expected
    return VerifyOut(
        asset_id=asset.id,
        cid=asset.cid,
        expected_hash=expected,
        actual_hash=actual,
        verified=verified,
        encrypted=asset.encrypted,
        detail="SHA-256 matches on-chain contentHash" if verified else "Hash mismatch detected",
    )


@router.get("/{asset_id}/download")
async def download_asset(
    asset_id: int,
    session: SessionDep,
    ipfs: IPFSDep,
    chain: OptionalChainDep,
    master_key: MasterKeyDep,
    caller: OptionalAddress,
    range_header: str | None = Header(default=None, alias="Range"),
) -> Response:
    """Access-gated, integrity-verified download (supports HTTP Range slices for serverless)."""
    asset = await _load_or_sync_asset(asset_id, session, chain)
    allowed, kind = await _resolve_access(asset, caller, session, chain)
    if not allowed:
        if caller is None:
            raise HTTPException(
                status.HTTP_401_UNAUTHORIZED,
                "Sign in with Ethereum to access this protected asset",
                headers={"WWW-Authenticate": "Bearer"},
            )
        raise HTTPException(status.HTTP_403_FORBIDDEN, "Wallet does not have access to this asset")
    if asset.delivery_mode == "compute_only" and kind != "owner":
        raise HTTPException(
            status.HTTP_403_FORBIDDEN,
            "This dataset is Compute-Only. Raw download is disabled — upload a script in "
            "My Vault -> Compute Studio to run distributed compute on it.",
        )

    plaintext = await _fetch_and_decrypt(asset, session, ipfs, master_key)
    actual = sha256_hex(plaintext)
    expected = normalize_hash(asset.content_hash)
    if actual != expected:
        raise HTTPException(
            status.HTTP_502_BAD_GATEWAY,
            f"Integrity check failed: expected {expected}, got {actual}",
        )

    total = len(plaintext)
    filename = asset.filename or f"etheros-asset-{asset.id}"
    encoded_name = quote(filename)
    headers = {
        "Accept-Ranges": "bytes",
        "Content-Disposition": f"attachment; filename*=UTF-8''{encoded_name}",
        "X-Etheros-CID": asset.cid,
        "X-Etheros-Content-Hash": actual,
        "X-Etheros-Verified": "true",
    }

    if range_header and range_header.startswith("bytes=") and total > 0:
        spec = range_header.removeprefix("bytes=").split(",", 1)[0].strip()
        start_s, _, end_s = spec.partition("-")
        try:
            start = int(start_s) if start_s else 0
            end = min(int(end_s), total - 1) if end_s else total - 1
        except ValueError as exc:
            raise HTTPException(status.HTTP_416_REQUESTED_RANGE_NOT_SATISFIABLE, "Invalid Range") from exc
        if start < 0 or start >= total or end < start:
            raise HTTPException(status.HTTP_416_REQUESTED_RANGE_NOT_SATISFIABLE, "Range out of bounds")
        headers["Content-Range"] = f"bytes {start}-{end}/{total}"
        return Response(
            content=plaintext[start : end + 1],
            status_code=status.HTTP_206_PARTIAL_CONTENT,
            media_type=asset.mime_type or "application/octet-stream",
            headers=headers,
        )

    return Response(
        content=plaintext, media_type=asset.mime_type or "application/octet-stream", headers=headers
    )
