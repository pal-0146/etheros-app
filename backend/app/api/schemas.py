"""Pydantic request/response schemas (camelCase over the wire)."""

from __future__ import annotations

from datetime import datetime
from typing import Literal

from pydantic import BaseModel, ConfigDict, Field
from pydantic.alias_generators import to_camel


class ApiModel(BaseModel):
    model_config = ConfigDict(alias_generator=to_camel, populate_by_name=True, from_attributes=True)


# --- Auth ------------------------------------------------------------------
class NonceOut(ApiModel):
    nonce: str
    expires_in: int


class VerifyIn(ApiModel):
    message: str = Field(min_length=1, max_length=4_000)
    signature: str = Field(pattern=r"^0x[0-9a-fA-F]{130}$")


class TokenOut(ApiModel):
    access_token: str
    token_type: Literal["bearer"] = "bearer"  # noqa: S105
    address: str
    expires_at: datetime


class MeOut(ApiModel):
    address: str


# --- IPFS --------------------------------------------------------------------
class UploadOut(ApiModel):
    cid: str
    content_hash: str
    file_size: int
    stored_size: int
    mime_type: str
    filename: str
    encrypted: bool
    provider: str
    gateway_url: str | None


# --- Assets ------------------------------------------------------------------
Visibility = Literal["public", "paid", "private"]
DeliveryMode = Literal["downloadable", "compute_only", "both"]
AccessKind = Literal["owner", "purchased", "granted", "public", "none"]


class AssetOut(ApiModel):
    id: int
    owner: str
    cid: str
    content_hash: str
    title: str
    description: str
    mime_type: str
    file_size: int
    visibility: Visibility
    delivery_mode: DeliveryMode = "downloadable"
    price_wei: str
    encrypted: bool
    active: bool
    access_count: int
    filename: str | None
    created_at: datetime
    updated_at: datetime
    gateway_url: str | None = None


class AssetPage(ApiModel):
    items: list[AssetOut]
    total: int
    limit: int
    offset: int


class AccessOut(ApiModel):
    asset_id: int
    account: str
    has_access: bool
    kind: AccessKind


class GrantOut(ApiModel):
    account: str
    kind: Literal["granted", "purchased"]
    updated_at: datetime


class VerifyOut(ApiModel):
    asset_id: int
    cid: str
    expected_hash: str
    actual_hash: str | None
    verified: bool
    encrypted: bool
    detail: str | None = None


# --- Vault / activity / stats ---------------------------------------------------
class VaultOut(ApiModel):
    address: str
    owned: list[AssetOut]
    shared: list[AssetOut]
    purchased: list[AssetOut]
    pending_withdrawals_wei: str


class ActivityOut(ApiModel):
    id: int
    event_type: str
    asset_id: int | None
    actor: str | None
    counterparty: str | None
    amount_wei: str | None
    block_number: int
    tx_hash: str
    occurred_at: datetime


class StatsOut(ApiModel):
    total_assets: int
    active_assets: int
    public_assets: int
    paid_assets: int
    private_assets: int
    unique_owners: int
    total_events: int


# --- Health -----------------------------------------------------------------------
class ComponentHealth(ApiModel):
    ok: bool
    detail: str | None = None


class ChainHealth(ApiModel):
    ok: bool
    chain_id: int
    vault_address: str | None
    latest_block: int | None = None
    indexed_block: int | None = None
    indexer_error: str | None = None


class HealthOut(ApiModel):
    status: Literal["ok", "degraded"]
    version: str
    environment: str
    database: ComponentHealth
    ipfs: ComponentHealth
    ipfs_provider: str
    chain: ChainHealth


# --- Compute-to-Data ---------------------------------------------------------
class ComputeInfoOut(ApiModel):
    ok: bool
    provider: str
    nodes: list[str]
    timeout_seconds: int
    max_output_mb: int


class ScriptCreateIn(ApiModel):
    name: str = Field(min_length=1, max_length=160)
    description: str = Field(default="", max_length=1_000)
    filename: str = Field(default="script.py", max_length=255)
    code: str = Field(min_length=1, max_length=250_000)


class ScriptOut(ApiModel):
    id: int
    owner: str
    name: str
    description: str
    language: str
    filename: str
    cid: str
    content_hash: str
    code_preview: str
    file_size: int
    created_at: datetime


class JobRunIn(ApiModel):
    asset_id: int = Field(ge=1)
    script_id: int = Field(ge=1)


class JobOut(ApiModel):
    id: int
    asset_id: int
    asset_title: str | None = None
    script_id: int
    script_name: str | None = None
    runner: str
    provider: str
    worker_node: str
    status: str
    exit_code: int | None
    stdout: str
    stderr: str
    gatekeeper_passed: bool
    gatekeeper_detail: str
    result_cid: str | None
    result_hash: str | None
    result_filename: str | None
    result_mime: str | None
    result_size: int | None
    duration_ms: int
    created_at: datetime
    completed_at: datetime | None
