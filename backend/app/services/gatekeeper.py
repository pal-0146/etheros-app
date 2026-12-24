"""Output Gatekeeper: blocks raw dataset exfiltration from Compute-to-Data jobs."""

from __future__ import annotations

import hashlib
import io
import mimetypes
import zipfile
from dataclasses import dataclass
from pathlib import PurePath

BLOCKED_EXTENSIONS = {".exe", ".dll", ".so", ".dylib", ".bat", ".cmd", ".ps1", ".sh", ".msi"}


@dataclass
class GatekeeperVerdict:
    passed: bool
    detail: str
    packaged_bytes: bytes | None = None
    packaged_filename: str | None = None
    packaged_mime: str | None = None
    packaged_hash: str | None = None


def _sha256_hex(data: bytes) -> str:
    return "0x" + hashlib.sha256(data).hexdigest()


def _extract_meaningful_lines(data: bytes) -> set[str]:
    try:
        text = data.decode("utf-8", errors="strict")
    except UnicodeDecodeError:
        return set()
    lines = set()
    for raw in text.splitlines():
        norm = " ".join(raw.strip().split())
        if len(norm) >= 12:
            lines.add(norm)
    return lines


def _sample_binary_chunks(data: bytes, chunk_size: int = 64, max_samples: int = 500) -> set[bytes]:
    if len(data) < chunk_size:
        return set()
    step = max(chunk_size, len(data) // max_samples)
    return {data[i : i + chunk_size] for i in range(0, len(data) - chunk_size + 1, step)}


def evaluate_outputs(
    *,
    input_data: bytes,
    output_files: dict[str, bytes],
    max_output_bytes: int = 2 * 1024 * 1024,
    max_ratio_of_input: float = 0.5,
) -> GatekeeperVerdict:
    """Validate compute outputs against exfiltration rules and package verified results."""
    if not output_files:
        return GatekeeperVerdict(
            passed=False,
            detail="Script produced no output files in ETHEROS_OUTPUT_DIR.",
        )

    total_out = sum(len(b) for b in output_files.values())
    if total_out == 0:
        return GatekeeperVerdict(passed=False, detail="All output files are empty.")

    # Adaptive size cap: allow small summaries/models (up to 256 KB floor) while preventing
    # dumping large multi-MB raw datasets wholesale.
    adaptive_cap = min(max_output_bytes, max(256 * 1024, int(len(input_data) * max_ratio_of_input)))
    if total_out > adaptive_cap:
        return GatekeeperVerdict(
            passed=False,
            detail=(
                f"Exfiltration guard: total output size ({total_out:,} B) exceeds allowed cap "
                f"({adaptive_cap:,} B)."
            ),
        )

    input_hash = _sha256_hex(input_data)
    input_lines = _extract_meaningful_lines(input_data)
    input_chunks = _sample_binary_chunks(input_data)

    for name, content in output_files.items():
        ext = PurePath(name).suffix.lower()
        if ext in BLOCKED_EXTENSIONS:
            return GatekeeperVerdict(
                passed=False,
                detail=f"Blocked unsafe output file extension: {name}",
            )

        # 1. Exact copy check
        if len(content) == len(input_data) and _sha256_hex(content) == input_hash:
            return GatekeeperVerdict(
                passed=False,
                detail=f"Exfiltration blocked: '{name}' is an exact copy of the protected input dataset.",
            )

        # 2. Verbatim line overlap check (catches CSV/JSON/text row dumps)
        if len(input_lines) >= 3:
            out_lines = _extract_meaningful_lines(content)
            if out_lines:
                overlap = input_lines.intersection(out_lines)
                input_ratio = len(overlap) / len(input_lines)
                out_ratio = len(overlap) / len(out_lines)
                if len(overlap) >= 3 and (input_ratio >= 0.25 or (len(overlap) >= 5 and out_ratio >= 0.5)):
                    return GatekeeperVerdict(
                        passed=False,
                        detail=(
                            f"Exfiltration blocked: '{name}' reproduces {len(overlap)} verbatim rows "
                            f"({input_ratio:.0%}) from the protected dataset."
                        ),
                    )

        # 3. Binary chunk overlap check (catches raw binary/MP4/Parquet copies or slices)
        if len(input_chunks) >= 4 and len(content) >= 256:
            hits = sum(1 for chunk in input_chunks if chunk in content)
            chunk_ratio = hits / len(input_chunks)
            if chunk_ratio >= 0.25:
                return GatekeeperVerdict(
                    passed=False,
                    detail=(
                        f"Exfiltration blocked: '{name}' contains {chunk_ratio:.0%} raw byte chunks "
                        "copied from the protected dataset."
                    ),
                )

    # Package verified output(s)
    if len(output_files) == 1:
        filename, payload = next(iter(output_files.items()))
        safe_name = PurePath(filename).name or "result.bin"
        mime = mimetypes.guess_type(safe_name)[0] or "application/octet-stream"
    else:
        buf = io.BytesIO()
        with zipfile.ZipFile(buf, "w", compression=zipfile.ZIP_DEFLATED) as zf:
            for fname, payload in sorted(output_files.items()):
                zf.writestr(PurePath(fname).name, payload)
        payload = buf.getvalue()
        safe_name = "compute-results.zip"
        mime = "application/zip"

    return GatekeeperVerdict(
        passed=True,
        detail=(
            f"Gatekeeper passed: {len(output_files)} verified output file(s), "
            f"{len(payload):,} B total, 0 raw data leaks detected."
        ),
        packaged_bytes=payload,
        packaged_filename=safe_name,
        packaged_mime=mime,
        packaged_hash=_sha256_hex(payload),
    )
