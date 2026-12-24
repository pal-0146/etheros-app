"""Read-side Ethereum client for EtherosDataVault (web3.py, async)."""

from __future__ import annotations

import logging
from dataclasses import dataclass, field
from typing import Any, Protocol

from eth_utils import event_abi_to_log_topic, to_checksum_address
from web3 import AsyncHTTPProvider, AsyncWeb3
from web3.exceptions import ContractLogicError

from app.contracts import load_vault_abi

logger = logging.getLogger("etheros.chain")

VISIBILITY = {0: "public", 1: "paid", 2: "private"}
DELIVERY_MODE = {0: "downloadable", 1: "compute_only", 2: "both"}
ACCESS_KIND = {0: "none", 1: "granted", 2: "purchased"}


@dataclass
class ChainAsset:
    id: int
    owner: str
    cid: str
    content_hash: str
    title: str
    description: str
    mime_type: str
    file_size: int
    visibility: str
    price_wei: int
    encrypted: bool
    active: bool
    created_at: int
    updated_at: int
    access_count: int
    delivery_mode: str = "downloadable"


@dataclass
class ChainEvent:
    name: str
    args: dict[str, Any]
    block_number: int
    tx_hash: str
    log_index: int


@dataclass
class ChainInfo:
    chain_id: int
    address: str
    deploy_block: int = 0
    extra: dict[str, Any] = field(default_factory=dict)


class ChainClient(Protocol):
    info: ChainInfo

    async def is_connected(self) -> bool: ...
    async def block_number(self) -> int: ...
    async def block_timestamp(self, block_number: int) -> int: ...
    async def get_asset(self, asset_id: int) -> ChainAsset | None: ...
    async def has_access(self, asset_id: int, account: str) -> bool: ...
    async def access_kind(self, asset_id: int, account: str) -> str: ...
    async def pending_withdrawals(self, account: str) -> int: ...
    async def get_events(self, from_block: int, to_block: int) -> list[ChainEvent]: ...
    async def aclose(self) -> None: ...


def _hex(value: Any) -> str:
    return "0x" + bytes(value).hex()


def asset_from_tuple(raw: Any) -> ChainAsset:
    if len(raw) >= 16:
        (
            asset_id,
            owner,
            cid,
            content_hash,
            title,
            description,
            mime_type,
            file_size,
            visibility,
            delivery_mode,
            price,
            encrypted,
            active,
            created_at,
            updated_at,
            access_count,
        ) = raw[:16]
        mode_str = DELIVERY_MODE.get(int(delivery_mode), "downloadable")
    else:
        (
            asset_id,
            owner,
            cid,
            content_hash,
            title,
            description,
            mime_type,
            file_size,
            visibility,
            price,
            encrypted,
            active,
            created_at,
            updated_at,
            access_count,
        ) = raw
        mode_str = "downloadable"
    return ChainAsset(
        id=int(asset_id),
        owner=to_checksum_address(owner),
        cid=cid,
        content_hash=_hex(content_hash),
        title=title,
        description=description,
        mime_type=mime_type,
        file_size=int(file_size),
        visibility=VISIBILITY[int(visibility)],
        delivery_mode=mode_str,
        price_wei=int(price),
        encrypted=bool(encrypted),
        active=bool(active),
        created_at=int(created_at),
        updated_at=int(updated_at),
        access_count=int(access_count),
    )


class Web3ChainClient:
    def __init__(self, rpc_url: str, address: str, chain_id: int, deploy_block: int = 0) -> None:
        self.w3 = AsyncWeb3(AsyncHTTPProvider(rpc_url, request_kwargs={"timeout": 20}))
        abi = load_vault_abi()
        self.info = ChainInfo(
            chain_id=chain_id, address=to_checksum_address(address), deploy_block=deploy_block
        )
        self.contract = self.w3.eth.contract(address=self.info.address, abi=abi)
        self._events = {
            event_abi_to_log_topic(item): item["name"] for item in abi if item.get("type") == "event"
        }
        self._timestamps: dict[int, int] = {}

    async def is_connected(self) -> bool:
        try:
            return await self.w3.is_connected()
        except Exception:
            return False

    async def block_number(self) -> int:
        return int(await self.w3.eth.block_number)

    async def block_timestamp(self, block_number: int) -> int:
        if block_number not in self._timestamps:
            block = await self.w3.eth.get_block(block_number)
            if len(self._timestamps) > 10_000:
                self._timestamps.clear()
            self._timestamps[block_number] = int(block["timestamp"])
        return self._timestamps[block_number]

    async def get_asset(self, asset_id: int) -> ChainAsset | None:
        try:
            raw = await self.contract.functions.getAsset(asset_id).call()
        except ContractLogicError:
            return None
        return asset_from_tuple(raw)

    async def has_access(self, asset_id: int, account: str) -> bool:
        return bool(await self.contract.functions.hasAccess(asset_id, to_checksum_address(account)).call())

    async def access_kind(self, asset_id: int, account: str) -> str:
        kind = await self.contract.functions.accessKindOf(asset_id, to_checksum_address(account)).call()
        return ACCESS_KIND[int(kind)]

    async def pending_withdrawals(self, account: str) -> int:
        return int(await self.contract.functions.pendingWithdrawals(to_checksum_address(account)).call())

    async def get_events(self, from_block: int, to_block: int) -> list[ChainEvent]:
        logs = await self.w3.eth.get_logs(
            {"address": self.info.address, "fromBlock": from_block, "toBlock": to_block}
        )
        events: list[ChainEvent] = []
        for log in logs:
            if not log["topics"]:
                continue
            name = self._events.get(bytes(log["topics"][0]))
            if not name:
                continue
            decoded = self.contract.events[name]().process_log(log)
            events.append(
                ChainEvent(
                    name=name,
                    args=dict(decoded["args"]),
                    block_number=int(decoded["blockNumber"]),
                    tx_hash=_hex(decoded["transactionHash"]),
                    log_index=int(decoded["logIndex"]),
                )
            )
        events.sort(key=lambda e: (e.block_number, e.log_index))
        return events

    async def aclose(self) -> None:
        try:
            await self.w3.provider.disconnect()
        except Exception:  # pragma: no cover - best effort
            logger.debug("Provider disconnect failed", exc_info=True)
