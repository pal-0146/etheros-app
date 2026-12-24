"""Shared pytest fixtures: isolated SQLite DB, fake Ethereum chain client, and signed SIWE helper."""

from __future__ import annotations

import base64
import os
from collections.abc import AsyncIterator
from datetime import UTC, datetime
from pathlib import Path

import httpx
import pytest
from eth_account import Account
from eth_account.messages import encode_defunct
from eth_utils import to_checksum_address

from app.core.config import Settings
from app.main import create_app
from app.services.chain import ChainAsset, ChainEvent, ChainInfo


class FakeChainClient:
    """In-memory EtherosDataVault simulator matching the Solidity contract's rules."""

    def __init__(self, chain_id: int = 31337) -> None:
        self.info = ChainInfo(
            chain_id=chain_id,
            address=to_checksum_address("0x5FbDB2315678afecb367f032d93F642f64180aa3"),
            deploy_block=1,
        )
        self.head = 1
        self.assets: dict[int, ChainAsset] = {}
        self.access: dict[tuple[int, str], str] = {}
        self.withdrawals: dict[str, int] = {}
        self.events: list[ChainEvent] = []

    def _emit(self, name: str, args: dict) -> None:
        self.head += 1
        tx_hash = "0x" + f"{self.head:064x}"
        self.events.append(
            ChainEvent(name=name, args=args, block_number=self.head, tx_hash=tx_hash, log_index=0)
        )

    def publish(
        self,
        *,
        owner: str,
        cid: str,
        content_hash: str,
        title: str,
        description: str = "",
        mime_type: str = "text/plain",
        file_size: int = 10,
        visibility: str = "public",
        delivery_mode: str = "downloadable",
        price_wei: int = 0,
        encrypted: bool = False,
    ) -> ChainAsset:
        asset_id = len(self.assets) + 1
        owner_cs = to_checksum_address(owner)
        now = int(datetime.now(UTC).timestamp())
        asset = ChainAsset(
            id=asset_id,
            owner=owner_cs,
            cid=cid,
            content_hash=content_hash,
            title=title,
            description=description,
            mime_type=mime_type,
            file_size=file_size,
            visibility=visibility,
            delivery_mode=delivery_mode,
            price_wei=price_wei,
            encrypted=encrypted,
            active=True,
            created_at=now,
            updated_at=now,
            access_count=0,
        )
        self.assets[asset_id] = asset
        vis_code = {"public": 0, "paid": 1, "private": 2}[visibility]
        self._emit(
            "AssetPublished",
            {
                "id": asset_id,
                "owner": owner_cs,
                "cid": cid,
                "contentHash": bytes.fromhex(content_hash[2:]),
                "visibility": vis_code,
                "price": price_wei,
                "encrypted": encrypted,
            },
        )
        return asset

    def grant(self, asset_id: int, grantee: str) -> None:
        asset = self.assets[asset_id]
        grantee_cs = to_checksum_address(grantee)
        self.access[(asset_id, grantee_cs)] = "granted"
        asset.access_count += 1
        self._emit("AccessGranted", {"id": asset_id, "owner": asset.owner, "grantee": grantee_cs})

    def revoke(self, asset_id: int, grantee: str) -> None:
        asset = self.assets[asset_id]
        grantee_cs = to_checksum_address(grantee)
        self.access.pop((asset_id, grantee_cs), None)
        asset.access_count = max(0, asset.access_count - 1)
        self._emit("AccessRevoked", {"id": asset_id, "owner": asset.owner, "grantee": grantee_cs})

    def purchase(self, asset_id: int, buyer: str) -> None:
        asset = self.assets[asset_id]
        buyer_cs = to_checksum_address(buyer)
        if self.access.get((asset_id, buyer_cs)) is None:
            asset.access_count += 1
        self.access[(asset_id, buyer_cs)] = "purchased"
        self.withdrawals[asset.owner] = self.withdrawals.get(asset.owner, 0) + asset.price_wei
        self._emit(
            "AccessPurchased",
            {"id": asset_id, "buyer": buyer_cs, "owner": asset.owner, "price": asset.price_wei, "fee": 0},
        )

    async def is_connected(self) -> bool:
        return True

    async def block_number(self) -> int:
        return self.head

    async def block_timestamp(self, block_number: int) -> int:
        return 1_750_000_000 + block_number

    async def get_asset(self, asset_id: int) -> ChainAsset | None:
        return self.assets.get(asset_id)

    async def has_access(self, asset_id: int, account: str) -> bool:
        asset = self.assets.get(asset_id)
        if asset is None:
            return False
        checksum = to_checksum_address(account)
        if checksum == asset.owner:
            return True
        kind = self.access.get((asset_id, checksum), "none")
        if kind == "purchased":
            return True
        if not asset.active:
            return False
        if asset.visibility == "public":
            return True
        return kind == "granted"

    async def access_kind(self, asset_id: int, account: str) -> str:
        return self.access.get((asset_id, to_checksum_address(account)), "none")

    async def pending_withdrawals(self, account: str) -> int:
        return self.withdrawals.get(to_checksum_address(account), 0)

    async def get_events(self, from_block: int, to_block: int) -> list[ChainEvent]:
        return [e for e in self.events if from_block <= e.block_number <= to_block]

    async def aclose(self) -> None:
        return None


def build_siwe_message(
    address: str, nonce: str, *, domain: str = "localhost:3000", chain_id: int = 31337
) -> str:
    issued = datetime.now(UTC).isoformat().replace("+00:00", "Z")
    return (
        f"{domain} wants you to sign in with your Ethereum account:\n"
        f"{address}\n\n"
        f"Sign in to Etheros Data Vault.\n\n"
        f"URI: http://{domain}\n"
        f"Version: 1\n"
        f"Chain ID: {chain_id}\n"
        f"Nonce: {nonce}\n"
        f"Issued At: {issued}"
    )


async def sign_in(client: httpx.AsyncClient, account) -> str:
    nonce = (await client.get("/api/auth/nonce")).json()["nonce"]
    msg = build_siwe_message(account.address, nonce)
    sig = "0x" + Account.sign_message(encode_defunct(text=msg), account.key).signature.hex()
    resp = await client.post("/api/auth/verify", json={"message": msg, "signature": sig})
    assert resp.status_code == 200, resp.text
    return resp.json()["accessToken"]


@pytest.fixture
def alice():
    return Account.create()


@pytest.fixture
def bob():
    return Account.create()


@pytest.fixture
def carol():
    return Account.create()


@pytest.fixture
def fake_chain() -> FakeChainClient:
    return FakeChainClient()


@pytest.fixture
async def client(tmp_path: Path, fake_chain: FakeChainClient) -> AsyncIterator[httpx.AsyncClient]:
    settings = Settings(
        app_env="test",
        database_url=f"sqlite+aiosqlite:///{(tmp_path / 'test.db').as_posix()}",
        local_ipfs_dir=str(tmp_path / "ipfs"),
        master_encryption_key=base64.b64encode(os.urandom(32)).decode("ascii"),
        jwt_secret="test-jwt-secret-with-at-least-32-chars-012345",
        indexer_enabled=False,
    )
    app = create_app(settings, chain_override=fake_chain, start_indexer=False)
    async with app.router.lifespan_context(app):
        transport = httpx.ASGITransport(app=app)
        async with httpx.AsyncClient(transport=transport, base_url="http://testserver") as http_client:
            yield http_client
