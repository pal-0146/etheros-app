from __future__ import annotations

from datetime import UTC, datetime, timedelta

from fastapi import APIRouter, HTTPException, status
from sqlalchemy import delete

from app.api.deps import CurrentAddress, SessionDep, SettingsDep
from app.api.schemas import MeOut, NonceOut, TokenOut, VerifyIn
from app.core.security import create_access_token
from app.core.siwe import SiweError, generate_nonce, verify_message
from app.db.models import AuthNonce
from app.db.session import as_utc

router = APIRouter(prefix="/auth", tags=["auth"])

CLOCK_SKEW = timedelta(minutes=5)


@router.get("/nonce", response_model=NonceOut)
async def get_nonce(session: SessionDep, settings: SettingsDep) -> NonceOut:
    """Issue a single-use nonce to embed in an EIP-4361 (SIWE) message."""
    now = datetime.now(UTC)
    await session.execute(delete(AuthNonce).where(AuthNonce.created_at < now - timedelta(days=1)))
    nonce = generate_nonce()
    session.add(AuthNonce(nonce=nonce, created_at=now))
    await session.commit()
    return NonceOut(nonce=nonce, expires_in=settings.siwe_nonce_ttl_seconds)


@router.post("/verify", response_model=TokenOut)
async def verify(body: VerifyIn, session: SessionDep, settings: SettingsDep) -> TokenOut:
    """Verify a signed SIWE message and exchange it for a JWT bearer token."""
    now = datetime.now(UTC)
    try:
        parsed = verify_message(
            body.message,
            body.signature,
            allowed_domains=settings.effective_siwe_domains,
            allowed_chain_ids={settings.chain_id},
            now=now,
        )
    except SiweError as exc:
        raise HTTPException(status.HTTP_401_UNAUTHORIZED, str(exc)) from exc

    if parsed.issued_at > now + CLOCK_SKEW:
        raise HTTPException(status.HTTP_401_UNAUTHORIZED, "Message issued in the future")

    record = await session.get(AuthNonce, parsed.nonce)
    ttl = timedelta(seconds=settings.siwe_nonce_ttl_seconds)
    if record is None or record.used_at is not None or as_utc(record.created_at) + ttl < now:
        raise HTTPException(status.HTTP_401_UNAUTHORIZED, "Nonce is invalid, expired or already used")
    record.used_at = now
    await session.commit()

    token, expires_at = create_access_token(parsed.address, settings)
    return TokenOut(access_token=token, address=parsed.address, expires_at=expires_at)


@router.get("/me", response_model=MeOut)
async def me(address: CurrentAddress) -> MeOut:
    return MeOut(address=address)
