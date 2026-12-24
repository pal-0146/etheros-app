"""FastAPI dependencies: settings, DB sessions, services and SIWE/JWT auth."""

from __future__ import annotations

from collections.abc import AsyncIterator
from typing import Annotated

from fastapi import Depends, HTTPException, Request, status
from fastapi.security import HTTPAuthorizationCredentials, HTTPBearer
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import Settings
from app.core.security import TokenError, decode_access_token
from app.services.chain import ChainClient
from app.services.compute import ComputeDriver
from app.services.indexer import Indexer
from app.services.ipfs import IPFSStorage

_bearer = HTTPBearer(auto_error=False)


def get_settings(request: Request) -> Settings:
    return request.app.state.settings


async def get_session(request: Request) -> AsyncIterator[AsyncSession]:
    async with request.app.state.db.sessionmaker() as session:
        yield session


def get_ipfs(request: Request) -> IPFSStorage:
    return request.app.state.ipfs


def get_compute(request: Request) -> ComputeDriver:
    return request.app.state.compute


def get_master_key(request: Request) -> bytes:
    return request.app.state.master_key


def get_optional_chain(request: Request) -> ChainClient | None:
    return request.app.state.chain


def get_chain(request: Request) -> ChainClient:
    chain = request.app.state.chain
    if chain is None:
        raise HTTPException(
            status.HTTP_503_SERVICE_UNAVAILABLE,
            "Blockchain not configured: deploy EtherosDataVault or set VAULT_ADDRESS",
        )
    return chain


def get_indexer(request: Request) -> Indexer | None:
    return request.app.state.indexer


def get_optional_address(
    settings: Annotated[Settings, Depends(get_settings)],
    credentials: Annotated[HTTPAuthorizationCredentials | None, Depends(_bearer)],
) -> str | None:
    if credentials is None:
        return None
    try:
        return decode_access_token(credentials.credentials, settings)
    except TokenError as exc:
        raise HTTPException(
            status.HTTP_401_UNAUTHORIZED, f"Invalid token: {exc}", headers={"WWW-Authenticate": "Bearer"}
        ) from exc


def get_current_address(address: Annotated[str | None, Depends(get_optional_address)]) -> str:
    if address is None:
        raise HTTPException(
            status.HTTP_401_UNAUTHORIZED,
            "Sign in with Ethereum required",
            headers={"WWW-Authenticate": "Bearer"},
        )
    return address


SettingsDep = Annotated[Settings, Depends(get_settings)]
SessionDep = Annotated[AsyncSession, Depends(get_session)]
IPFSDep = Annotated[IPFSStorage, Depends(get_ipfs)]
ComputeDep = Annotated[ComputeDriver, Depends(get_compute)]
ChainDep = Annotated[ChainClient, Depends(get_chain)]
OptionalChainDep = Annotated[ChainClient | None, Depends(get_optional_chain)]
IndexerDep = Annotated[Indexer | None, Depends(get_indexer)]
MasterKeyDep = Annotated[bytes, Depends(get_master_key)]
CurrentAddress = Annotated[str, Depends(get_current_address)]
OptionalAddress = Annotated[str | None, Depends(get_optional_address)]
