"""Pluggable IPFS storage drivers: Local CIDv1 dev store, Kubo HTTP RPC and Pinata."""

from __future__ import annotations

import abc
import asyncio
import json
import logging
from pathlib import Path

import httpx

from app.core.config import Settings
from app.services.cid import cid_v1_raw, is_valid_cid

logger = logging.getLogger("etheros.ipfs")


class IPFSError(RuntimeError):
    """Raised when the storage backend fails or returns invalid content."""


class IPFSNotFound(IPFSError):
    pass


class IPFSStorage(abc.ABC):
    name: str = "abstract"

    def __init__(self, public_gateway_url: str) -> None:
        self.public_gateway_url = public_gateway_url.rstrip("/")

    @abc.abstractmethod
    async def add(self, data: bytes, filename: str) -> str:
        """Store + pin content and return its CID."""

    @abc.abstractmethod
    async def cat(self, cid: str) -> bytes:
        """Fetch content bytes for a CID."""

    @abc.abstractmethod
    async def health(self) -> bool: ...

    def gateway_url(self, cid: str) -> str:
        return f"{self.public_gateway_url}/ipfs/{cid}"

    async def aclose(self) -> None:  # noqa: B027 - optional hook
        pass

    @staticmethod
    def _check_cid(cid: str) -> None:
        if not is_valid_cid(cid):
            raise IPFSError(f"Invalid CID: {cid}")


class LocalIPFSStorage(IPFSStorage):
    """Zero-config dev store. Content is addressed by a real CIDv1 (raw, sha2-256) and
    re-verified on every read, so it behaves like IPFS without running a node."""

    name = "local"

    def __init__(self, root: str | Path, public_gateway_url: str) -> None:
        super().__init__(public_gateway_url)
        self.root = Path(root)
        self.root.mkdir(parents=True, exist_ok=True)

    def _path(self, cid: str) -> Path:
        self._check_cid(cid)
        return self.root / cid

    async def add(self, data: bytes, filename: str) -> str:
        cid = cid_v1_raw(data)
        path = self._path(cid)
        if not path.exists():
            tmp = path.with_suffix(".tmp")
            await asyncio.to_thread(tmp.write_bytes, data)
            await asyncio.to_thread(tmp.replace, path)
        return cid

    async def cat(self, cid: str) -> bytes:
        path = self._path(cid)
        if not path.exists():
            raise IPFSNotFound(cid)
        data = await asyncio.to_thread(path.read_bytes)
        if cid_v1_raw(data) != cid:
            raise IPFSError(f"Local store corruption detected for {cid}")
        return data

    async def health(self) -> bool:
        return self.root.is_dir()

    def gateway_url(self, cid: str) -> str:
        return f"local://{cid}"


class KuboIPFSStorage(IPFSStorage):
    """Kubo (go-ipfs) node via its HTTP RPC API (default http://127.0.0.1:5001)."""

    name = "kubo"

    def __init__(
        self, api_url: str, public_gateway_url: str, client: httpx.AsyncClient | None = None
    ) -> None:
        super().__init__(public_gateway_url)
        self.api_url = api_url.rstrip("/")
        self.client = client or httpx.AsyncClient(timeout=httpx.Timeout(120.0, connect=10.0))

    async def add(self, data: bytes, filename: str) -> str:
        try:
            resp = await self.client.post(
                f"{self.api_url}/api/v0/add",
                params={"cid-version": "1", "raw-leaves": "true", "pin": "true"},
                files={"file": (filename, data, "application/octet-stream")},
            )
            resp.raise_for_status()
        except httpx.HTTPError as exc:
            raise IPFSError(f"Kubo add failed: {exc}") from exc
        # Kubo streams NDJSON; the final line describes the root.
        lines = [line for line in resp.text.splitlines() if line.strip()]
        cid = json.loads(lines[-1])["Hash"]
        self._check_cid(cid)
        return cid

    async def cat(self, cid: str) -> bytes:
        self._check_cid(cid)
        try:
            resp = await self.client.post(f"{self.api_url}/api/v0/cat", params={"arg": cid})
        except httpx.HTTPError as exc:
            raise IPFSError(f"Kubo cat failed: {exc}") from exc
        if resp.status_code == 500 and "not found" in resp.text.lower():
            raise IPFSNotFound(cid)
        if resp.is_error:
            raise IPFSError(f"Kubo cat failed with HTTP {resp.status_code}")
        return resp.content

    async def health(self) -> bool:
        try:
            resp = await self.client.post(f"{self.api_url}/api/v0/version", timeout=5.0)
            return resp.is_success
        except httpx.HTTPError:
            return False

    async def aclose(self) -> None:
        await self.client.aclose()


class PinataIPFSStorage(IPFSStorage):
    """Pinata pinning service (JWT auth) with retrieval through a Pinata gateway."""

    name = "pinata"

    def __init__(
        self,
        jwt: str,
        api_url: str,
        gateway_url: str,
        gateway_token: str = "",
        client: httpx.AsyncClient | None = None,
    ) -> None:
        super().__init__(gateway_url)
        if not jwt:
            raise ValueError("PINATA_JWT is required when IPFS_PROVIDER=pinata")
        self.api_url = api_url.rstrip("/")
        self.gateway_token = gateway_token
        self.client = client or httpx.AsyncClient(
            timeout=httpx.Timeout(120.0, connect=10.0), headers={"Authorization": f"Bearer {jwt}"}
        )

    async def add(self, data: bytes, filename: str) -> str:
        try:
            resp = await self.client.post(
                f"{self.api_url}/pinning/pinFileToIPFS",
                files={"file": (filename, data, "application/octet-stream")},
                data={
                    "pinataOptions": json.dumps({"cidVersion": 1}),
                    "pinataMetadata": json.dumps({"name": filename, "keyvalues": {"app": "etheros"}}),
                },
            )
            resp.raise_for_status()
        except httpx.HTTPError as exc:
            raise IPFSError(f"Pinata pin failed: {exc}") from exc
        cid = resp.json()["IpfsHash"]
        self._check_cid(cid)
        return cid

    async def cat(self, cid: str) -> bytes:
        self._check_cid(cid)
        params = {"pinataGatewayToken": self.gateway_token} if self.gateway_token else None
        try:
            resp = await self.client.get(self.gateway_url(cid), params=params, follow_redirects=True)
        except httpx.HTTPError as exc:
            raise IPFSError(f"Pinata gateway fetch failed: {exc}") from exc
        if resp.status_code == 404:
            raise IPFSNotFound(cid)
        if resp.is_error:
            raise IPFSError(f"Pinata gateway returned HTTP {resp.status_code}")
        return resp.content

    async def health(self) -> bool:
        try:
            resp = await self.client.get(f"{self.api_url}/data/testAuthentication", timeout=5.0)
            return resp.is_success
        except httpx.HTTPError:
            return False

    async def aclose(self) -> None:
        await self.client.aclose()


def build_ipfs_storage(settings: Settings) -> IPFSStorage:
    if settings.ipfs_provider == "kubo":
        return KuboIPFSStorage(settings.kubo_api_url, settings.public_gateway_url)
    if settings.ipfs_provider == "pinata":
        return PinataIPFSStorage(
            settings.pinata_jwt,
            settings.pinata_api_url,
            settings.pinata_gateway_url,
            settings.pinata_gateway_token,
        )
    return LocalIPFSStorage(settings.local_ipfs_dir, settings.public_gateway_url)
