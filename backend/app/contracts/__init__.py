"""Contract ABI + deployment registry, auto-synced from contracts/ by the Hardhat deploy script."""

from __future__ import annotations

import json
from functools import lru_cache
from pathlib import Path
from typing import Any

_DIR = Path(__file__).resolve().parent


@lru_cache
def load_vault_abi() -> list[dict[str, Any]]:
    return json.loads((_DIR / "EtherosDataVault.abi.json").read_text(encoding="utf-8"))


def load_deployments() -> dict[str, dict[str, Any]]:
    path = _DIR / "deployments.json"
    if not path.exists():
        return {}
    return json.loads(path.read_text(encoding="utf-8"))


def resolve_deployment(chain_id: int, override_address: str = "") -> tuple[str | None, int]:
    """Return (vault address, deployment block) for a chain. An env override wins."""
    record = load_deployments().get(str(chain_id)) or {}
    recorded = record.get("address")
    block = int(record.get("blockNumber", 0))
    if override_address:
        same = bool(recorded) and recorded.lower() == override_address.lower()
        return override_address, block if same else 0
    return recorded, block if recorded else 0
