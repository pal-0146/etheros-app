"""Content addressing helpers: SHA-256 content hashes and CIDv1 computation."""

from __future__ import annotations

import base64
import hashlib
import re

# multicodec / multihash constants
_CID_V1 = 0x01
_RAW_CODEC = 0x55
_SHA2_256 = 0x12
_SHA2_256_LEN = 0x20

_CID_V0_RE = re.compile(r"^Qm[1-9A-HJ-NP-Za-km-z]{44}$")
_CID_V1_RE = re.compile(r"^b[a-z2-7]{20,}$")


def sha256_bytes(data: bytes) -> bytes:
    return hashlib.sha256(data).digest()


def sha256_hex(data: bytes) -> str:
    """0x-prefixed SHA-256 digest, matching the on-chain `bytes32 contentHash`."""
    return "0x" + hashlib.sha256(data).hexdigest()


def cid_v1_raw(data: bytes) -> str:
    """CIDv1 (raw codec, sha2-256, base32 multibase) - identical to Kubo `--cid-version=1`
    output for single-block content (<= 256 KiB) and a valid, verifiable CID for any size."""
    multihash = bytes([_SHA2_256, _SHA2_256_LEN]) + sha256_bytes(data)
    cid_bytes = bytes([_CID_V1, _RAW_CODEC]) + multihash
    return "b" + base64.b32encode(cid_bytes).decode("ascii").lower().rstrip("=")


def is_valid_cid(value: str) -> bool:
    return bool(_CID_V0_RE.match(value) or _CID_V1_RE.match(value))


def normalize_hash(value: str) -> str:
    value = value.lower()
    return value if value.startswith("0x") else "0x" + value
