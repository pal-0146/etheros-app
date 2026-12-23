from __future__ import annotations

import mimetypes
from datetime import UTC, datetime, timedelta
from pathlib import PurePath

from fastapi import APIRouter, File, Form, HTTPException, Response, UploadFile, status
from sqlalchemy import delete, select

from app.api.deps import CurrentAddress, IPFSDep, MasterKeyDep, SessionDep, SettingsDep
from app.api.schemas import UploadOut
from app.db.models import Upload, UploadChunk
from app.services import crypto
from app.services.cid import sha256_hex
from app.services.ipfs import IPFSError

router = APIRouter(prefix="/ipfs", tags=["ipfs"])

CHUNK = 1024 * 1024


def _safe_filename(name: str | None) -> str:
    base = PurePath((name or "").replace("\\", "/")).name.strip()
    base = "".join(ch for ch in base if ch.isprintable() and ch not in '<>:"|?*')
    return (base or "file")[:255]


async def _pin_and_record(
    *,
    plaintext: bytes,
    raw_filename: str | None,
    raw_content_type: str | None,
    encrypt: bool,
    uploader: str,
    session: SessionDep,
    ipfs: IPFSDep,
    master_key: bytes,
) -> UploadOut:
    if not plaintext:
        raise HTTPException(status.HTTP_400_BAD_REQUEST, "File is empty")

    filename = _safe_filename(raw_filename)
    mime_type = (raw_content_type or mimetypes.guess_type(filename)[0] or "application/octet-stream")[:100]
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
    """Hash, optionally encrypt (AES-256-GCM) and pin a file to IPFS."""
    limit = settings.max_upload_bytes
    buffer = bytearray()
    while chunk := await file.read(CHUNK):
        buffer.extend(chunk)
        if len(buffer) > limit:
            raise HTTPException(
                status.HTTP_413_CONTENT_TOO_LARGE, f"File exceeds {settings.max_upload_mb} MB"
            )

    return await _pin_and_record(
        plaintext=bytes(buffer),
        raw_filename=file.filename,
        raw_content_type=file.content_type,
        encrypt=encrypt,
        uploader=uploader,
        session=session,
        ipfs=ipfs,
        master_key=master_key,
    )


@router.post("/upload/chunk", response_model=None)
async def upload_chunk(
    session: SessionDep,
    settings: SettingsDep,
    ipfs: IPFSDep,
    master_key: MasterKeyDep,
    uploader: CurrentAddress,
    upload_id: str = Form(..., min_length=8, max_length=64),
    chunk_index: int = Form(..., ge=0, le=500),
    total_chunks: int = Form(..., ge=1, le=500),
    filename: str = Form("file"),
    mime_type: str = Form("application/octet-stream"),
    encrypt: bool = Form(False),
    chunk: UploadFile = File(...),
) -> UploadOut | Response:
    """Chunked upload endpoint so large files (>4.5 MB) bypass serverless body limits."""
    if chunk_index >= total_chunks:
        raise HTTPException(status.HTTP_400_BAD_REQUEST, "chunk_index must be < total_chunks")

    cutoff = datetime.now(UTC) - timedelta(hours=1)
    await session.execute(delete(UploadChunk).where(UploadChunk.created_at < cutoff))

    data = await chunk.read()
    if not data:
        raise HTTPException(status.HTTP_400_BAD_REQUEST, "Empty chunk")
    if len(data) > 4 * 1024 * 1024:
        raise HTTPException(status.HTTP_413_CONTENT_TOO_LARGE, "Single chunk exceeds 4 MB")

    existing = await session.scalar(
        select(UploadChunk).where(UploadChunk.upload_id == upload_id, UploadChunk.chunk_index == chunk_index)
    )
    if existing is None:
        session.add(
            UploadChunk(
                upload_id=upload_id,
                chunk_index=chunk_index,
                uploader=uploader,
                data=data,
            )
        )
    else:
        existing.data = data
    await session.commit()

    if chunk_index < total_chunks - 1:
        return Response(
            content='{"status":"chunk_stored"}',
            status_code=status.HTTP_202_ACCEPTED,
            media_type="application/json",
        )

    rows = (
        await session.scalars(
            select(UploadChunk)
            .where(UploadChunk.upload_id == upload_id, UploadChunk.uploader == uploader)
            .order_by(UploadChunk.chunk_index.asc())
        )
    ).all()
    if len(rows) != total_chunks:
        raise HTTPException(
            status.HTTP_400_BAD_REQUEST,
            f"Expected {total_chunks} chunks, found {len(rows)}",
        )

    assembled = b"".join(r.data for r in rows)
    await session.execute(delete(UploadChunk).where(UploadChunk.upload_id == upload_id))
    await session.commit()

    if len(assembled) > settings.max_upload_bytes:
        raise HTTPException(status.HTTP_413_CONTENT_TOO_LARGE, f"File exceeds {settings.max_upload_mb} MB")

    return await _pin_and_record(
        plaintext=assembled,
        raw_filename=filename,
        raw_content_type=mime_type,
        encrypt=encrypt,
        uploader=uploader,
        session=session,
        ipfs=ipfs,
        master_key=master_key,
    )
