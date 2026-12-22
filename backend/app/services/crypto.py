"""AES-256-GCM envelope encryption for Private / Paid assets.

Each file gets a random 256-bit data key (DEK). The file is encrypted with the DEK and
the DEK is wrapped with the server master key; only the wrapped DEK is stored in the DB.
Blob layout: MAGIC (5 bytes) | nonce (12 bytes) | ciphertext + GCM tag.
"""

from __future__ import annotations

import base64
import logging
import os
from pathlib import Path

from cryptography.exceptions import InvalidTag
from cryptography.hazmat.primitives.ciphers.aead import AESGCM

logger = logging.getLogger("etheros.crypto")

MAGIC = b"ETHR\x01"
NONCE_SIZE = 12
FILE_AAD = b"etheros:file:v1"
KEY_AAD = b"etheros:dek:v1"


class DecryptionError(ValueError):
    pass


def generate_key() -> bytes:
    return AESGCM.generate_key(bit_length=256)


def encrypt(plaintext: bytes, key: bytes, aad: bytes = FILE_AAD) -> bytes:
    nonce = os.urandom(NONCE_SIZE)
    return MAGIC + nonce + AESGCM(key).encrypt(nonce, plaintext, aad)


def decrypt(blob: bytes, key: bytes, aad: bytes = FILE_AAD) -> bytes:
    if len(blob) < len(MAGIC) + NONCE_SIZE + 16 or not blob.startswith(MAGIC):
        raise DecryptionError("Not an Etheros encrypted blob")
    nonce = blob[len(MAGIC) : len(MAGIC) + NONCE_SIZE]
    try:
        return AESGCM(key).decrypt(nonce, blob[len(MAGIC) + NONCE_SIZE :], aad)
    except InvalidTag as exc:
        raise DecryptionError("Authentication tag mismatch") from exc


def wrap_key(dek: bytes, master_key: bytes) -> bytes:
    return encrypt(dek, master_key, KEY_AAD)


def unwrap_key(wrapped: bytes, master_key: bytes) -> bytes:
    return decrypt(wrapped, master_key, KEY_AAD)


def resolve_master_key(configured: bytes | None, key_file: Path, *, allow_generate: bool) -> bytes:
    """Use the configured key; in development persist an auto-generated key to `key_file`."""
    if configured:
        return configured
    if key_file.exists():
        key = base64.b64decode(key_file.read_text(encoding="ascii").strip())
        if len(key) != 32:
            raise ValueError(f"Invalid master key in {key_file}")
        return key
    if not allow_generate:
        raise RuntimeError("MASTER_ENCRYPTION_KEY is required")
    key = generate_key()
    key_file.parent.mkdir(parents=True, exist_ok=True)
    key_file.write_text(base64.b64encode(key).decode("ascii"), encoding="ascii")
    logger.warning("Generated development master encryption key at %s", key_file)
    return key
