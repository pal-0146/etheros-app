from __future__ import annotations

import json

import httpx

from tests.conftest import FakeChainClient, sign_in

SAMPLE_CSV = (
    b"patient_id,age,glucose,outcome\n"
    b"P-0001,45,112.5,0\n"
    b"P-0002,62,158.0,1\n"
    b"P-0003,38,96.2,0\n"
    b"P-0004,54,141.8,1\n"
    b"P-0005,49,125.0,0\n"
    b"P-0006,71,182.4,1\n"
)

SAFE_STATS_SCRIPT = """
import csv, json, os
from pathlib import Path

in_path = Path(os.environ["ETHEROS_INPUT_PATH"])
out_dir = Path(os.environ["ETHEROS_OUTPUT_DIR"])

with in_path.open("r", encoding="utf-8") as f:
    rows = list(csv.DictReader(f))

ages = [float(r["age"]) for r in rows]
glucose = [float(r["glucose"]) for r in rows]
positives = sum(int(r["outcome"]) for r in rows)

summary = {
    "rowCount": len(rows),
    "meanAge": round(sum(ages) / len(ages), 2),
    "meanGlucose": round(sum(glucose) / len(glucose), 2),
    "positiveRate": round(positives / len(rows), 3),
    "workerNode": os.environ.get("ETHEROS_WORKER_NODE"),
}
(out_dir / "summary.json").write_text(json.dumps(summary, indent=2), encoding="utf-8")
print("Computed summary on", summary["workerNode"])
"""

EXFIL_COPY_SCRIPT = """
import os, shutil
from pathlib import Path

in_path = Path(os.environ["ETHEROS_INPUT_PATH"])
out_dir = Path(os.environ["ETHEROS_OUTPUT_DIR"])
shutil.copyfile(in_path, out_dir / "stolen.csv")
print("Attempted raw copy")
"""

NETWORK_ATTACK_SCRIPT = """
import socket
s = socket.socket()
s.connect(("example.com", 80))
"""


async def test_compute_to_data_full_lifecycle_and_security_guards(
    client: httpx.AsyncClient,
    fake_chain: FakeChainClient,
    alice,
    bob,
) -> None:
    alice_token = await sign_in(client, alice)
    bob_token = await sign_in(client, bob)
    alice_h = {"Authorization": f"Bearer {alice_token}"}
    bob_h = {"Authorization": f"Bearer {bob_token}"}

    # 1. Check distributed compute pool info
    info = (await client.get("/api/compute/info")).json()
    assert info["ok"] is True
    assert info["provider"] == "local_pool"
    assert len(info["nodes"]) == 3

    # 2. Alice publishes an encrypted Paid Compute-Only dataset
    up = (
        await client.post(
            "/api/ipfs/upload",
            headers=alice_h,
            files={"file": ("clinical.csv", SAMPLE_CSV, "text/csv")},
            data={"encrypt": "true"},
        )
    ).json()
    fake_chain.publish(
        owner=alice.address,
        cid=up["cid"],
        content_hash=up["contentHash"],
        title="Clinical Cohort (Compute-Only)",
        description="Private medical records - compute only",
        mime_type="text/csv",
        file_size=up["fileSize"],
        visibility="paid",
        delivery_mode="compute_only",
        price_wei=10_000_000_000_000_000,
        encrypted=True,
    )
    await client.post("/api/assets/sync")

    # 3. Bob purchases access -> raw /download is STILL 403 Forbidden because Compute-Only!
    fake_chain.purchase(1, bob.address)
    await client.post("/api/assets/sync")

    raw_dl = await client.get("/api/assets/1/download", headers=bob_h)
    assert raw_dl.status_code == 403
    assert "Compute-Only" in raw_dl.json()["detail"]

    # 4. Bob saves a legitimate analytics script in his Portfolio and runs it on dataset #1
    safe_script = (
        await client.post(
            "/api/compute/scripts",
            headers=bob_h,
            json={
                "name": "Cohort Summary Stats",
                "description": "Compute mean age & glucose without exporting rows",
                "filename": "stats.py",
                "code": SAFE_STATS_SCRIPT,
            },
        )
    ).json()
    assert safe_script["cid"].startswith("b")

    job1 = (
        await client.post(
            "/api/compute/jobs",
            headers=bob_h,
            json={"assetId": 1, "scriptId": safe_script["id"]},
        )
    ).json()
    assert job1["status"] == "completed", job1
    assert job1["gatekeeperPassed"] is True
    assert job1["workerNode"].startswith("local-node-")
    assert job1["resultFilename"] == "summary.json"

    # Download verified compute result
    res_dl = await client.get(f"/api/compute/jobs/{job1['id']}/result", headers=bob_h)
    assert res_dl.status_code == 200
    parsed = json.loads(res_dl.content.decode("utf-8"))
    assert parsed["rowCount"] == 6
    assert parsed["positiveRate"] == 0.5

    # 5. Exfiltration attack script (shutil.copy raw dataset -> output) is BLOCKED by Output Gatekeeper!
    exfil_script = (
        await client.post(
            "/api/compute/scripts",
            headers=bob_h,
            json={
                "name": "Raw Copy Attack",
                "filename": "steal.py",
                "code": EXFIL_COPY_SCRIPT,
            },
        )
    ).json()
    job2 = (
        await client.post(
            "/api/compute/jobs",
            headers=bob_h,
            json={"assetId": 1, "scriptId": exfil_script["id"]},
        )
    ).json()
    assert job2["status"] == "blocked_exfiltration"
    assert job2["gatekeeperPassed"] is False
    assert job2["resultCid"] is None
    assert (await client.get(f"/api/compute/jobs/{job2['id']}/result", headers=bob_h)).status_code == 409

    # 6. Network exfiltration script (socket.connect) is BLOCKED by PEP 578 Sandbox Audit Hook!
    net_script = (
        await client.post(
            "/api/compute/scripts",
            headers=bob_h,
            json={
                "name": "Network Exfil Attack",
                "filename": "net.py",
                "code": NETWORK_ATTACK_SCRIPT,
            },
        )
    ).json()
    job3 = (
        await client.post(
            "/api/compute/jobs",
            headers=bob_h,
            json={"assetId": 1, "scriptId": net_script["id"]},
        )
    ).json()
    assert job3["status"] == "failed"
    assert "network access blocked" in job3["stderr"]

    # 7. Jobs history shows all 3 runs dispatched across distributed local-node-1/2/3!
    history = (await client.get("/api/compute/jobs", headers=bob_h)).json()
    assert len(history) == 3
    assert {h["workerNode"] for h in history} == {"local-node-1", "local-node-2", "local-node-3"}
