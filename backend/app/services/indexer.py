"""Background event indexer: polls EtherosDataVault logs into the database."""

from __future__ import annotations

import asyncio
import contextlib
import logging
import time

from sqlalchemy.ext.asyncio import async_sessionmaker

from app.db.models import IndexerState
from app.services.assets import apply_event
from app.services.chain import ChainClient

logger = logging.getLogger("etheros.indexer")


class Indexer:
    def __init__(
        self,
        chain: ChainClient,
        sessionmaker: async_sessionmaker,
        *,
        start_block: int | None = None,
        batch_blocks: int = 2_000,
        confirmations: int = 0,
        poll_seconds: float = 4.0,
    ) -> None:
        self.chain = chain
        self.sessionmaker = sessionmaker
        self.start_block = start_block if start_block is not None else chain.info.deploy_block
        self.batch_blocks = max(1, batch_blocks)
        self.confirmations = max(0, confirmations)
        self.poll_seconds = poll_seconds
        self.state_key = f"vault:{chain.info.chain_id}:{chain.info.address.lower()}"
        self.last_block: int | None = None
        self.last_error: str | None = None
        self._last_sync_ts: float = 0.0
        self._lock = asyncio.Lock()
        self._task: asyncio.Task | None = None
        self._stop = asyncio.Event()

    async def _load_cursor(self) -> int:
        async with self.sessionmaker() as session:
            state = await session.get(IndexerState, self.state_key)
            return state.last_block if state else self.start_block - 1

    async def sync_once(self) -> int:
        """Index all confirmed blocks since the cursor. Returns number of new events applied."""
        async with self._lock:
            cursor = await self._load_cursor()
            head = await self.chain.block_number() - self.confirmations
            if head < 0:
                return 0
            if head < cursor:
                # Chain was reset (e.g. local Hardhat restart): re-index from the start block.
                logger.warning("Chain head %s is behind cursor %s; re-indexing", head, cursor)
                cursor = self.start_block - 1
            applied = 0
            while cursor < head:
                start = cursor + 1
                end = min(head, cursor + self.batch_blocks)
                events = await self.chain.get_events(start, end)
                async with self.sessionmaker() as session, session.begin():
                    for event in events:
                        if await apply_event(session, self.chain, event):
                            applied += 1
                    state = await session.get(IndexerState, self.state_key)
                    if state is None:
                        session.add(IndexerState(key=self.state_key, last_block=end))
                    else:
                        state.last_block = end
                cursor = end
            self.last_block = cursor
            self.last_error = None
            self._last_sync_ts = time.monotonic()
            if applied:
                logger.info("Indexed %d event(s) up to block %d", applied, cursor)
            return applied

    async def sync_if_stale(self, min_interval_seconds: float = 8.0) -> None:
        """On-demand throttled sync for serverless environments without background loops."""
        if self._task is not None or self._lock.locked():
            return
        if (time.monotonic() - self._last_sync_ts) < min_interval_seconds:
            return
        try:
            await self.sync_once()
        except Exception as exc:
            self.last_error = str(exc)
            logger.warning("On-demand sync failed: %s", exc)

    async def _run(self) -> None:
        logger.info("Indexer started for %s from block %s", self.chain.info.address, self.start_block)
        while not self._stop.is_set():
            try:
                await self.sync_once()
            except Exception as exc:
                self.last_error = str(exc)
                logger.warning("Indexer iteration failed: %s", exc)
            with contextlib.suppress(TimeoutError):
                await asyncio.wait_for(self._stop.wait(), timeout=self.poll_seconds)

    def start(self) -> None:
        if self._task is None:
            self._stop.clear()
            self._task = asyncio.create_task(self._run(), name="etheros-indexer")

    async def stop(self) -> None:
        self._stop.set()
        if self._task is not None:
            await self._task
            self._task = None
