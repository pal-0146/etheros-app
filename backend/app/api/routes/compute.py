"""Compute-to-Data API routes: reusable scripts portfolio and distributed job execution."""

from __future__ import annotations

from datetime import UTC, datetime
from pathlib import PurePath
from urllib.parse import quote

from fastapi import APIRouter, File, Form, HTTPException, Query, Response, UploadFile, status
from sqlalchemy import select

from app.api.deps import (
    ComputeDep,
    CurrentAddress,
    IPFSDep,
    MasterKeyDep,
    OptionalChainDep,
    SessionDep,
    SettingsDep,
)
from app.api.routes.assets import _fetch_and_decrypt, _load_or_sync_asset, _resolve_access
from app.api.schemas import ComputeInfoOut, JobOut, JobRunIn, ScriptCreateIn, ScriptOut
from app.db.models import Asset, ComputeJob, ComputeScript
from app.db.session import as_utc
from app.services.cid import normalize_hash, sha256_hex
from app.services.gatekeeper import evaluate_outputs
from app.services.ipfs import IPFSError, IPFSNotFound

router = APIRouter(prefix="/compute", tags=["compute"])


def _safe_py_filename(name: str | None) -> str:
    base = PurePath((name or "script.py").replace("\\", "/")).name.strip()
    base = "".join(ch for ch in base if ch.isprintable() and ch not in '<>:"|?*') or "script.py"
    if not base.lower().endswith(".py"):
        base += ".py"
    return base[:255]


def _script_to_out(s: ComputeScript) -> ScriptOut:
    return ScriptOut(
        id=s.id,
        owner=s.owner,
        name=s.name,
        description=s.description,
        language=s.language,
        filename=s.filename,
        cid=s.cid,
        content_hash=s.content_hash,
        code_preview=s.code_preview,
        file_size=s.file_size,
        created_at=as_utc(s.created_at),
    )


def _job_to_out(
    job: ComputeJob,
    *,
    asset_title: str | None = None,
    script_name: str | None = None,
) -> JobOut:
    return JobOut(
        id=job.id,
        asset_id=job.asset_id,
        asset_title=asset_title,
        script_id=job.script_id,
        script_name=script_name,
        runner=job.runner,
        provider=job.provider,
        worker_node=job.worker_node,
        status=job.status,
        exit_code=job.exit_code,
        stdout=job.stdout,
        stderr=job.stderr,
        gatekeeper_passed=job.gatekeeper_passed,
        gatekeeper_detail=job.gatekeeper_detail,
        result_cid=job.result_cid,
        result_hash=job.result_hash,
        result_filename=job.result_filename,
        result_mime=job.result_mime,
        result_size=job.result_size,
        duration_ms=job.duration_ms,
        created_at=as_utc(job.created_at),
        completed_at=as_utc(job.completed_at) if job.completed_at else None,
    )


@router.get("/info", response_model=ComputeInfoOut)
async def compute_info(compute: ComputeDep, settings: SettingsDep) -> ComputeInfoOut:
    info = await compute.health()
    return ComputeInfoOut(
        ok=bool(info["ok"]),
        provider=str(info["provider"]),
        nodes=list(info["nodes"]),
        timeout_seconds=settings.compute_timeout_seconds,
        max_output_mb=settings.compute_max_output_mb,
    )


@router.get("/scripts", response_model=list[ScriptOut])
async def list_scripts(session: SessionDep, owner: CurrentAddress) -> list[ScriptOut]:
    rows = (
        await session.scalars(
            select(ComputeScript)
            .where(ComputeScript.owner == owner)
            .order_by(ComputeScript.created_at.desc())
        )
    ).all()
    return [_script_to_out(r) for r in rows]


@router.post("/scripts", response_model=ScriptOut, status_code=status.HTTP_201_CREATED)
async def create_script(
    body: ScriptCreateIn,
    session: SessionDep,
    ipfs: IPFSDep,
    owner: CurrentAddress,
) -> ScriptOut:
    """Save a reusable Python script/model to IPFS and the user's Portfolio."""
    raw = body.code.encode("utf-8")
    filename = _safe_py_filename(body.filename)
    try:
        cid = await ipfs.add(raw, filename)
    except IPFSError as exc:
        raise HTTPException(status.HTTP_502_BAD_GATEWAY, str(exc)) from exc

    script = ComputeScript(
        owner=owner,
        name=body.name.strip(),
        description=body.description.strip(),
        language="python",
        filename=filename,
        cid=cid,
        content_hash=sha256_hex(raw),
        code_preview=body.code[:1200],
        file_size=len(raw),
    )
    session.add(script)
    await session.commit()
    await session.refresh(script)
    return _script_to_out(script)


@router.post("/scripts/upload", response_model=ScriptOut, status_code=status.HTTP_201_CREATED)
async def upload_script_file(
    session: SessionDep,
    ipfs: IPFSDep,
    owner: CurrentAddress,
    file: UploadFile = File(...),
    name: str = Form(...),
    description: str = Form(""),
) -> ScriptOut:
    """Upload a .py script file directly to IPFS and save it in the user's Portfolio."""
    raw = await file.read()
    if not raw:
        raise HTTPException(status.HTTP_400_BAD_REQUEST, "Script file is empty")
    if len(raw) > 512 * 1024:
        raise HTTPException(status.HTTP_413_CONTENT_TOO_LARGE, "Script file exceeds 512 KB")
    try:
        text = raw.decode("utf-8")
    except UnicodeDecodeError as exc:
        raise HTTPException(status.HTTP_400_BAD_REQUEST, "Script must be UTF-8 Python text") from exc

    filename = _safe_py_filename(file.filename)
    try:
        cid = await ipfs.add(raw, filename)
    except IPFSError as exc:
        raise HTTPException(status.HTTP_502_BAD_GATEWAY, str(exc)) from exc

    script = ComputeScript(
        owner=owner,
        name=name.strip()[:160],
        description=description.strip()[:1000],
        language="python",
        filename=filename,
        cid=cid,
        content_hash=sha256_hex(raw),
        code_preview=text[:1200],
        file_size=len(raw),
    )
    session.add(script)
    await session.commit()
    await session.refresh(script)
    return _script_to_out(script)


@router.delete("/scripts/{script_id}", status_code=status.HTTP_204_NO_CONTENT)
async def delete_script(script_id: int, session: SessionDep, owner: CurrentAddress) -> Response:
    script = await session.get(ComputeScript, script_id)
    if script is None or script.owner.lower() != owner.lower():
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Script not found")
    await session.delete(script)
    await session.commit()
    return Response(status_code=status.HTTP_204_NO_CONTENT)


@router.post("/jobs", response_model=JobOut, status_code=status.HTTP_201_CREATED)
async def run_compute_job(
    body: JobRunIn,
    session: SessionDep,
    settings: SettingsDep,
    ipfs: IPFSDep,
    compute: ComputeDep,
    chain: OptionalChainDep,
    master_key: MasterKeyDep,
    runner: CurrentAddress,
) -> JobOut:
    """Execute a saved script on an authorized dataset inside an isolated distributed worker."""
    asset = await _load_or_sync_asset(body.asset_id, session, chain)
    allowed, kind = await _resolve_access(asset, runner, session, chain)
    if not allowed:
        raise HTTPException(
            status.HTTP_403_FORBIDDEN,
            "Wallet does not have access to run compute on this dataset",
        )
    if asset.delivery_mode == "downloadable" and kind != "owner":
        raise HTTPException(
            status.HTTP_403_FORBIDDEN,
            "This dataset is Download-Only and does not have Compute-to-Data enabled",
        )

    script = await session.get(ComputeScript, body.script_id)
    if script is None or script.owner.lower() != runner.lower():
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Script not found in your portfolio")

    # 1. Fetch & verify decrypted dataset inside backend/worker memory only (never sent to buyer)
    plaintext = await _fetch_and_decrypt(asset, session, ipfs, master_key)
    actual_hash = sha256_hex(plaintext)
    if actual_hash != normalize_hash(asset.content_hash):
        raise HTTPException(
            status.HTTP_502_BAD_GATEWAY,
            "Dataset integrity check failed before compute execution",
        )

    # 2. Fetch script from IPFS
    try:
        script_code = await ipfs.cat(script.cid)
    except (IPFSNotFound, IPFSError) as exc:
        raise HTTPException(status.HTTP_502_BAD_GATEWAY, f"Could not load script from IPFS: {exc}") from exc

    # 3. Dispatch to distributed ComputeDriver (network blocked, ephemeral workspace)
    exec_res = await compute.execute(
        script_code=script_code,
        script_name=script.filename,
        input_data=plaintext,
        input_filename=asset.filename or f"asset-{asset.id}.dat",
        timeout_seconds=settings.compute_timeout_seconds,
    )

    # 4. Run 4-layer Output Gatekeeper before exposing any result
    result_cid = result_hash = result_filename = result_mime = None
    result_size: int | None = None
    gatekeeper_passed = False

    if exec_res.exit_code != 0:
        job_status = "failed"
        gatekeeper_detail = exec_res.error or f"Script exited with non-zero code {exec_res.exit_code}"
    else:
        verdict = evaluate_outputs(
            input_data=plaintext,
            output_files=exec_res.output_files,
            max_output_bytes=settings.compute_max_output_mb * 1024 * 1024,
        )
        gatekeeper_passed = verdict.passed
        gatekeeper_detail = verdict.detail
        if not verdict.passed:
            job_status = "blocked_exfiltration"
        else:
            assert verdict.packaged_bytes is not None
            assert verdict.packaged_filename is not None
            try:
                result_cid = await ipfs.add(verdict.packaged_bytes, verdict.packaged_filename)
            except IPFSError as exc:
                raise HTTPException(
                    status.HTTP_502_BAD_GATEWAY, f"Failed pinning compute result: {exc}"
                ) from exc
            result_hash = verdict.packaged_hash
            result_filename = verdict.packaged_filename
            result_mime = verdict.packaged_mime
            result_size = len(verdict.packaged_bytes)
            job_status = "completed"

    job = ComputeJob(
        asset_id=asset.id,
        script_id=script.id,
        runner=runner,
        provider=exec_res.provider,
        worker_node=exec_res.worker_node,
        status=job_status,
        exit_code=exec_res.exit_code,
        stdout=exec_res.stdout,
        stderr=exec_res.stderr,
        gatekeeper_passed=gatekeeper_passed,
        gatekeeper_detail=gatekeeper_detail,
        result_cid=result_cid,
        result_hash=result_hash,
        result_filename=result_filename,
        result_mime=result_mime,
        result_size=result_size,
        duration_ms=exec_res.duration_ms,
        completed_at=datetime.now(UTC),
    )
    session.add(job)
    await session.commit()
    await session.refresh(job)
    return _job_to_out(job, asset_title=asset.title, script_name=script.name)


@router.get("/jobs", response_model=list[JobOut])
async def list_jobs(
    session: SessionDep,
    runner: CurrentAddress,
    asset_id: int | None = Query(default=None),
    script_id: int | None = Query(default=None),
    limit: int = Query(default=30, ge=1, le=100),
) -> list[JobOut]:
    stmt = select(ComputeJob).where(ComputeJob.runner == runner)
    if asset_id is not None:
        stmt = stmt.where(ComputeJob.asset_id == asset_id)
    if script_id is not None:
        stmt = stmt.where(ComputeJob.script_id == script_id)
    stmt = stmt.order_by(ComputeJob.created_at.desc()).limit(limit)
    jobs = (await session.scalars(stmt)).all()

    asset_ids = {j.asset_id for j in jobs}
    script_ids = {j.script_id for j in jobs}
    asset_titles = (
        {a.id: a.title for a in (await session.scalars(select(Asset).where(Asset.id.in_(asset_ids)))).all()}
        if asset_ids
        else {}
    )
    script_names = (
        {
            s.id: s.name
            for s in (
                await session.scalars(select(ComputeScript).where(ComputeScript.id.in_(script_ids)))
            ).all()
        }
        if script_ids
        else {}
    )
    return [
        _job_to_out(
            j,
            asset_title=asset_titles.get(j.asset_id),
            script_name=script_names.get(j.script_id),
        )
        for j in jobs
    ]


@router.get("/jobs/{job_id}/result")
async def download_job_result(
    job_id: int,
    session: SessionDep,
    ipfs: IPFSDep,
    runner: CurrentAddress,
) -> Response:
    """Download the Gatekeeper-verified output artifact of a completed compute job."""
    job = await session.get(ComputeJob, job_id)
    if job is None or job.runner.lower() != runner.lower():
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Compute job not found")
    if job.status != "completed" or not job.result_cid or not job.gatekeeper_passed:
        raise HTTPException(
            status.HTTP_409_CONFLICT,
            f"No verified result available (status={job.status}: {job.gatekeeper_detail})",
        )

    try:
        payload = await ipfs.cat(job.result_cid)
    except (IPFSNotFound, IPFSError) as exc:
        raise HTTPException(status.HTTP_502_BAD_GATEWAY, str(exc)) from exc

    filename = job.result_filename or f"compute-job-{job.id}.bin"
    headers = {
        "Content-Disposition": f"attachment; filename*=UTF-8''{quote(filename)}",
        "X-Etheros-CID": job.result_cid,
        "X-Etheros-Content-Hash": job.result_hash or sha256_hex(payload),
        "X-Etheros-Verified": "true",
    }
    return Response(
        content=payload,
        media_type=job.result_mime or "application/octet-stream",
        headers=headers,
    )
