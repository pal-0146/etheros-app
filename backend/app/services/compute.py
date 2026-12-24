"""Pluggable distributed Compute-to-Data drivers: LocalPool, Docker, Bacalhau, and Modal."""

from __future__ import annotations

import abc
import asyncio
import base64
import logging
import os
import shutil
import subprocess
import sys
import tempfile
import time
from dataclasses import dataclass, field
from pathlib import Path
from typing import TYPE_CHECKING

import httpx

if TYPE_CHECKING:
    from app.core.config import Settings

logger = logging.getLogger("etheros.compute")

MAX_LOG_CHARS = 16_000

# Executed inside the isolated worker subprocess before user code runs.
# Uses Python's PEP 578 audit hook to block outbound sockets and subprocess execution.
_SANDBOX_HARNESS = r"""
import os
import runpy
import sys

_BLOCKED_NET = frozenset({
    "socket.__new__",
    "socket.connect",
    "socket.getaddrinfo",
    "socket.bind",
    "socket.sendto",
    "urllib.Request",
    "http.client.connect",
})
_BLOCKED_PROC = frozenset({
    "subprocess.Popen",
    "os.system",
    "os.posix_spawn",
    "os.exec",
    "os.fork",
    "os.forkpty",
})

def _etheros_audit_hook(event, args):
    if event in _BLOCKED_NET:
        raise PermissionError(f"Etheros Sandbox: network access blocked ({event})")
    if event in _BLOCKED_PROC:
        raise PermissionError(f"Etheros Sandbox: process execution blocked ({event})")

script_path = sys.argv[1]
sys.argv = [script_path]
sys.addaudithook(_etheros_audit_hook)
runpy.run_path(script_path, run_name="__main__")
"""


@dataclass
class ComputeExecutionResult:
    provider: str
    worker_node: str
    exit_code: int
    stdout: str
    stderr: str
    duration_ms: int
    output_files: dict[str, bytes] = field(default_factory=dict)
    error: str | None = None


class ComputeDriver(abc.ABC):
    name: str = "abstract"

    @property
    @abc.abstractmethod
    def nodes(self) -> list[str]: ...

    @abc.abstractmethod
    async def execute(
        self,
        *,
        script_code: bytes,
        script_name: str,
        input_data: bytes,
        input_filename: str,
        timeout_seconds: int,
    ) -> ComputeExecutionResult: ...

    async def health(self) -> dict:
        return {"ok": True, "provider": self.name, "nodes": self.nodes}


def _collect_outputs(output_dir: Path) -> dict[str, bytes]:
    files: dict[str, bytes] = {}
    if not output_dir.exists():
        return files
    for p in sorted(output_dir.rglob("*")):
        if p.is_file():
            rel = p.relative_to(output_dir).as_posix()
            files[rel] = p.read_bytes()
    return files


class LocalPoolComputeDriver(ComputeDriver):
    """Multi-worker isolated subprocess pool simulating a distributed compute cluster locally.

    Features round-robin worker dispatch (node-1..node-N), ephemeral decrypted workspace,
    PEP 578 audit hook blocking network sockets & subprocesses, and hard execution timeouts.
    """

    name = "local_pool"

    def __init__(self, worker_count: int = 3) -> None:
        self._nodes = [f"local-node-{i}" for i in range(1, max(1, worker_count) + 1)]
        self._semaphores = {node: asyncio.Semaphore(1) for node in self._nodes}
        self._cursor = 0

    @property
    def nodes(self) -> list[str]:
        return list(self._nodes)

    def _pick_node(self) -> str:
        node = self._nodes[self._cursor % len(self._nodes)]
        self._cursor += 1
        return node

    async def execute(
        self,
        *,
        script_code: bytes,
        script_name: str,
        input_data: bytes,
        input_filename: str,
        timeout_seconds: int,
    ) -> ComputeExecutionResult:
        worker_node = self._pick_node()
        started = time.perf_counter()

        async with self._semaphores[worker_node]:
            with tempfile.TemporaryDirectory(prefix=f"etheros-{worker_node}-") as tmp:
                tmp_path = Path(tmp)
                in_dir = tmp_path / "input"
                out_dir = tmp_path / "outputs"
                script_dir = tmp_path / "script"
                in_dir.mkdir()
                out_dir.mkdir()
                script_dir.mkdir()

                safe_in_name = Path(input_filename or "dataset.bin").name
                input_file = in_dir / safe_in_name
                input_file.write_bytes(input_data)

                harness_file = script_dir / "_harness.py"
                harness_file.write_text(_SANDBOX_HARNESS, encoding="utf-8")

                user_script = script_dir / (Path(script_name or "script.py").name)
                user_script.write_bytes(script_code)

                env = {
                    "PATH": os.environ.get("PATH", ""),
                    "SYSTEMROOT": os.environ.get("SYSTEMROOT", ""),
                    "TEMP": str(tmp_path),
                    "TMP": str(tmp_path),
                    "PYTHONUNBUFFERED": "1",
                    "ETHEROS_INPUT_PATH": str(input_file),
                    "ETHEROS_INPUT_DIR": str(in_dir),
                    "ETHEROS_INPUT_FILENAME": safe_in_name,
                    "ETHEROS_OUTPUT_DIR": str(out_dir),
                    "ETHEROS_WORKER_NODE": worker_node,
                }

                def _run_sync() -> tuple[int, bytes, bytes, str | None]:
                    try:
                        completed = subprocess.run(  # noqa: S603 - isolated sandbox invocation
                            [sys.executable, "-I", str(harness_file), str(user_script)],
                            cwd=str(out_dir),
                            env=env,
                            capture_output=True,
                            timeout=timeout_seconds,
                            check=False,
                        )
                        return completed.returncode, completed.stdout, completed.stderr, None
                    except subprocess.TimeoutExpired as exc:
                        out_b = exc.stdout if isinstance(exc.stdout, bytes) else b""
                        return (
                            124,
                            out_b,
                            f"Execution timed out after {timeout_seconds}s".encode(),
                            f"Timed out after {timeout_seconds}s",
                        )

                exit_code, raw_out, raw_err, err_msg = await asyncio.to_thread(_run_sync)
                outputs = _collect_outputs(out_dir) if exit_code == 0 else {}
                duration_ms = int((time.perf_counter() - started) * 1000)

                return ComputeExecutionResult(
                    provider=self.name,
                    worker_node=worker_node,
                    exit_code=exit_code,
                    stdout=raw_out.decode("utf-8", errors="replace")[:MAX_LOG_CHARS],
                    stderr=raw_err.decode("utf-8", errors="replace")[:MAX_LOG_CHARS],
                    duration_ms=duration_ms,
                    output_files=outputs,
                    error=err_msg,
                )


class DockerComputeDriver(ComputeDriver):
    """Hardened Docker container sandbox (--network=none, --read-only, --cap-drop=ALL)."""

    name = "docker"

    def __init__(self, image: str = "python:3.12-slim", memory_mb: int = 512) -> None:
        self.image = image
        self.memory_mb = memory_mb

    @property
    def nodes(self) -> list[str]:
        return [f"docker:{self.image}"]

    async def health(self) -> dict:
        ok = shutil.which("docker") is not None
        return {"ok": ok, "provider": self.name, "nodes": self.nodes}

    async def execute(
        self,
        *,
        script_code: bytes,
        script_name: str,
        input_data: bytes,
        input_filename: str,
        timeout_seconds: int,
    ) -> ComputeExecutionResult:
        started = time.perf_counter()
        if shutil.which("docker") is None:
            return ComputeExecutionResult(
                provider=self.name,
                worker_node="docker:unavailable",
                exit_code=-1,
                stdout="",
                stderr="Docker binary not found on host.",
                duration_ms=0,
                error="Docker binary not found on host",
            )

        with tempfile.TemporaryDirectory(prefix="etheros-docker-") as tmp:
            tmp_path = Path(tmp)
            in_dir, out_dir, script_dir = tmp_path / "input", tmp_path / "outputs", tmp_path / "script"
            in_dir.mkdir()
            out_dir.mkdir()
            script_dir.mkdir()

            safe_in_name = Path(input_filename or "dataset.bin").name
            (in_dir / safe_in_name).write_bytes(input_data)
            (script_dir / "run.py").write_bytes(script_code)

            docker_cmd = [
                "docker",
                "run",
                "--rm",
                "--network=none",
                "--read-only",
                "--cap-drop=ALL",
                "--cpus=1",
                f"--memory={self.memory_mb}m",
                "--pids-limit=64",
                "--tmpfs",
                "/tmp:size=64m",  # noqa: S108 - isolated container tmpfs mount
                "-v",
                f"{in_dir}:/data/input:ro",
                "-v",
                f"{out_dir}:/outputs:rw",
                "-v",
                f"{script_dir}:/script:ro",
                "-e",
                f"ETHEROS_INPUT_PATH=/data/input/{safe_in_name}",
                "-e",
                "ETHEROS_INPUT_DIR=/data/input",
                "-e",
                f"ETHEROS_INPUT_FILENAME={safe_in_name}",
                "-e",
                "ETHEROS_OUTPUT_DIR=/outputs",
                "-e",
                "ETHEROS_WORKER_NODE=docker-sandbox",
                self.image,
                "python",
                "/script/run.py",
            ]

            def _run_docker_sync() -> tuple[int, bytes, bytes, str | None]:
                try:
                    completed = subprocess.run(  # noqa: S603 - fixed docker sandbox args
                        docker_cmd,
                        capture_output=True,
                        timeout=timeout_seconds,
                        check=False,
                    )
                    return completed.returncode, completed.stdout, completed.stderr, None
                except subprocess.TimeoutExpired:
                    return (
                        124,
                        b"",
                        f"Container timed out after {timeout_seconds}s".encode(),
                        f"Container timed out after {timeout_seconds}s",
                    )

            exit_code, raw_out, raw_err, err_msg = await asyncio.to_thread(_run_docker_sync)
            outputs = _collect_outputs(out_dir) if exit_code == 0 else {}
            return ComputeExecutionResult(
                provider=self.name,
                worker_node=f"docker:{self.image}",
                exit_code=exit_code,
                stdout=raw_out.decode("utf-8", errors="replace")[:MAX_LOG_CHARS],
                stderr=raw_err.decode("utf-8", errors="replace")[:MAX_LOG_CHARS],
                duration_ms=int((time.perf_counter() - started) * 1000),
                output_files=outputs,
                error=err_msg,
            )


class RemoteSandboxComputeDriver(ComputeDriver):
    """HTTP bridge for Modal Sandboxes / Bacalhau Orchestrator / Remote Distributed Workers."""

    def __init__(self, provider_name: str, endpoint_url: str, auth_token: str = "") -> None:
        self.name = provider_name
        self.endpoint_url = endpoint_url.rstrip("/")
        self.auth_token = auth_token

    @property
    def nodes(self) -> list[str]:
        return [f"{self.name}:{self.endpoint_url}"]

    async def health(self) -> dict:
        return {"ok": bool(self.endpoint_url), "provider": self.name, "nodes": self.nodes}

    async def execute(
        self,
        *,
        script_code: bytes,
        script_name: str,
        input_data: bytes,
        input_filename: str,
        timeout_seconds: int,
    ) -> ComputeExecutionResult:
        started = time.perf_counter()
        if not self.endpoint_url:
            return ComputeExecutionResult(
                provider=self.name,
                worker_node=f"{self.name}:unconfigured",
                exit_code=-1,
                stdout="",
                stderr=f"COMPUTE_REMOTE_URL is required when COMPUTE_PROVIDER={self.name}",
                duration_ms=0,
                error="Remote compute endpoint not configured",
            )

        headers = {"Authorization": f"Bearer {self.auth_token}"} if self.auth_token else {}
        payload = {
            "scriptName": script_name,
            "scriptB64": base64.b64encode(script_code).decode("ascii"),
            "inputFilename": input_filename,
            "inputB64": base64.b64encode(input_data).decode("ascii"),
            "timeoutSeconds": timeout_seconds,
            "blockNetwork": True,
        }
        async with httpx.AsyncClient(timeout=timeout_seconds + 15) as client:
            resp = await client.post(self.endpoint_url, json=payload, headers=headers)
            resp.raise_for_status()
            body = resp.json()

        outputs = {name: base64.b64decode(b64) for name, b64 in (body.get("outputFiles") or {}).items()}
        return ComputeExecutionResult(
            provider=self.name,
            worker_node=str(body.get("workerNode") or f"{self.name}-node"),
            exit_code=int(body.get("exitCode", 0)),
            stdout=str(body.get("stdout", ""))[:MAX_LOG_CHARS],
            stderr=str(body.get("stderr", ""))[:MAX_LOG_CHARS],
            duration_ms=int((time.perf_counter() - started) * 1000),
            output_files=outputs,
            error=body.get("error"),
        )


def build_compute_driver(settings: Settings) -> ComputeDriver:
    if settings.compute_provider == "docker":
        return DockerComputeDriver(
            image=settings.compute_docker_image,
            memory_mb=settings.compute_memory_mb,
        )
    if settings.compute_provider in ("bacalhau", "modal"):
        return RemoteSandboxComputeDriver(
            settings.compute_provider,
            settings.compute_remote_url,
            settings.compute_remote_token,
        )
    return LocalPoolComputeDriver(worker_count=settings.compute_workers)
