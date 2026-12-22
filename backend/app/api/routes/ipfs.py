from __future__ import annotations

import mimetypes
from pathlib import PurePath

from fastapi import APIRouter, File, Form, HTTPException, UploadFile, status
from sqlalchemy import select

from app.api.deps import CurrentAddress, IPFSDep, MasterKeyDep, SessionDep, SettingsDep
from app.api.schemas import UploadOut
from app.db.models import Upload
from app.services import crypto
from app.services.cid import sha256_hex
from app.services.ipfs import IPFSError

router = APIRouter(prefix="/ipfs", tags=["ipfs"])

CHUNK = 1024 * 1024


def _safe_filename(name: str | None) -> str:
    base = PurePath((name or "").replace("\\", "/")).name.strip()
    base = "".join(ch for ch in base if ch.isprintable() and ch not in '<>:"|?*')
    return (base or "file")[:255]


@router.post("/upload", response_model=UploadOut, status_code=status.HTTP_201_CREATED)
async def upload(
    session: SessionDep,
    settings: SettingsDep,
    ipfs: IPFSDep,
    master_key: MasterKeyDep,
    uploader: CurrentAddress,
    file: UploadFile = File(...),
    encrypt: bool = Form(False),
) -> UploadOut:
    """Hash, optionally encrypt (AES-256-GCM) and pin a file to IPFS.

    The returned `cid` and `contentHash` (SHA-256 of the original plaintext) are then
    anchored on-chain by the client via `EtherosDataVault.publishAsset`.
    """
    limit = settings.max_upload_bytes
    buffer = bytearray()
    while chunk := await file.read(CHUNK):
        buffer.extend(chunk)
        if len(buffer) > limit:
            raise HTTPException(
                status.HTTP_413_CONTENT_TOO_LARGE, f"File exceeds {settings.max_upload_mb} MB"
            )
    if not buffer:
        raise HTTPException(status.HTTP_400_BAD_REQUEST, "File is empty")

    plaintext = bytes(buffer)
    filename = _safe_filename(file.filename)
    mime_type = (file.content_type or mimetypes.guess_type(filename)[0] or "application/octet-stream")[:100]
    content_hash = sha256_hex(plaintext)

    wrapped_key: bytes | None = None
    stored = plaintext
    if encrypt:
        dek = crypto.generate_key()
        stored = crypto.encrypt(plaintext, dek)
        wrapped_key = crypto.wrap_key(dek, master_key)

    try:
        cid = await ipfs.add(stored, "encrypted.bin" if encrypt else filename)
    except IPFSError as exc:
        raise HTTPException(status.HTTP_502_BAD_GATEWAY, str(exc)) from exc

    record = await session.scalar(select(Upload).where(Upload.cid == cid))
    if record is None:
        record = Upload(
            cid=cid,
            content_hash=content_hash,
            file_size=len(plaintext),
            stored_size=len(stored),
            mime_type=mime_type,
            filename=filename,
            encrypted=encrypt,
            wrapped_key=wrapped_key,
            uploader=uploader,
            provider=ipfs.name,
        )
        session.add(record)
        await session.commit()

    return UploadOut(
        cid=record.cid,
        content_hash=record.content_hash,
        file_size=record.file_size,
        stored_size=record.stored_size,
        mime_type=record.mime_type,
        filename=record.filename,
        encrypted=record.encrypted,
        provider=record.provider,
        gateway_url=None if record.encrypted else ipfs.gateway_url(record.cid),
    )
