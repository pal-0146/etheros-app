"""Sign-In with Ethereum (EIP-4361) message parsing and verification."""

from __future__ import annotations

import re
import secrets
from dataclasses import dataclass, field
from datetime import UTC, datetime

from eth_account import Account
from eth_account.messages import encode_defunct
from eth_utils import is_address, to_checksum_address

_HEADER = re.compile(r"^(?P<domain>\S+) wants you to sign in with your Ethereum account:$")
_FIELD = re.compile(
    r"^(?P<key>URI|Version|Chain ID|Nonce|Issued At|Expiration Time|Not Before|Request ID): (?P<value>.+)$"
)
_NONCE = re.compile(r"^[A-Za-z0-9]{8,}$")


class SiweError(ValueError):
    """Raised when a SIWE message is malformed or fails verification."""


@dataclass
class SiweMessage:
    domain: str
    address: str
    uri: str
    version: str
    chain_id: int
    nonce: str
    issued_at: datetime
    statement: str | None = None
    expiration_time: datetime | None = None
    not_before: datetime | None = None
    request_id: str | None = None
    resources: list[str] = field(default_factory=list)


def generate_nonce() -> str:
    return secrets.token_hex(16)


def _parse_time(value: str) -> datetime:
    try:
        parsed = datetime.fromisoformat(value.replace("Z", "+00:00"))
    except ValueError as exc:
        raise SiweError(f"Invalid timestamp: {value}") from exc
    if parsed.tzinfo is None:
        parsed = parsed.replace(tzinfo=UTC)
    return parsed


def parse_message(message: str) -> SiweMessage:
    lines = message.replace("\r\n", "\n").split("\n")
    if len(lines) < 7:
        raise SiweError("Message too short")

    header = _HEADER.match(lines[0])
    if not header:
        raise SiweError("Invalid SIWE header")
    address = lines[1].strip()
    if not is_address(address):
        raise SiweError("Invalid address")

    idx = 2
    statement: str | None = None
    if idx < len(lines) and lines[idx] == "":
        idx += 1
        if idx < len(lines) and not _FIELD.match(lines[idx]) and lines[idx] != "":
            statement = lines[idx]
            idx += 1
        if idx < len(lines) and lines[idx] == "":
            idx += 1

    fields: dict[str, str] = {}
    resources: list[str] = []
    while idx < len(lines):
        line = lines[idx]
        idx += 1
        if line == "Resources:":
            resources = [r[2:] for r in lines[idx:] if r.startswith("- ")]
            break
        if not line:
            continue
        match = _FIELD.match(line)
        if not match:
            raise SiweError(f"Unexpected line: {line!r}")
        fields[match.group("key")] = match.group("value").strip()

    for required in ("URI", "Version", "Chain ID", "Nonce", "Issued At"):
        if required not in fields:
            raise SiweError(f"Missing field: {required}")
    if fields["Version"] != "1":
        raise SiweError("Unsupported SIWE version")
    if not _NONCE.match(fields["Nonce"]):
        raise SiweError("Invalid nonce format")
    try:
        chain_id = int(fields["Chain ID"])
    except ValueError as exc:
        raise SiweError("Invalid chain id") from exc

    return SiweMessage(
        domain=header.group("domain"),
        address=to_checksum_address(address),
        statement=statement,
        uri=fields["URI"],
        version=fields["Version"],
        chain_id=chain_id,
        nonce=fields["Nonce"],
        issued_at=_parse_time(fields["Issued At"]),
        expiration_time=_parse_time(fields["Expiration Time"]) if "Expiration Time" in fields else None,
        not_before=_parse_time(fields["Not Before"]) if "Not Before" in fields else None,
        request_id=fields.get("Request ID"),
        resources=resources,
    )


def recover_signer(message: str, signature: str) -> str:
    try:
        return to_checksum_address(Account.recover_message(encode_defunct(text=message), signature=signature))
    except Exception as exc:
        raise SiweError("Invalid signature") from exc


def verify_message(
    message: str,
    signature: str,
    *,
    allowed_domains: list[str],
    allowed_chain_ids: set[int],
    now: datetime | None = None,
) -> SiweMessage:
    """Parse and verify a SIWE message. Nonce freshness is checked by the caller."""
    parsed = parse_message(message)
    now = now or datetime.now(UTC)

    if allowed_domains and parsed.domain not in allowed_domains:
        raise SiweError(f"Domain {parsed.domain!r} is not allowed")
    if allowed_chain_ids and parsed.chain_id not in allowed_chain_ids:
        raise SiweError(f"Chain id {parsed.chain_id} is not allowed")
    if parsed.expiration_time and now >= parsed.expiration_time:
        raise SiweError("Message has expired")
    if parsed.not_before and now < parsed.not_before:
        raise SiweError("Message is not yet valid")

    signer = recover_signer(message, signature)
    if signer != parsed.address:
        raise SiweError("Signature does not match address")
    return parsed
