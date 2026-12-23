from __future__ import annotations

import httpx
from eth_account import Account
from eth_account.messages import encode_defunct

from app.services.cid import cid_v1_raw, sha256_hex
from tests.conftest import build_siwe_message, sign_in


async def test_health_endpoint(client: httpx.AsyncClient) -> None:
    resp = await client.get("/api/health")
    assert resp.status_code == 200
    body = resp.json()
    assert body["status"] == "ok"
    assert body["version"] == "1.0.0"
    assert body["database"]["ok"] is True
    assert body["ipfs"]["ok"] is True
    assert body["ipfsProvider"] == "local"
    assert body["chain"]["ok"] is True


async def test_siwe_login_and_replay_protection(client: httpx.AsyncClient, alice, bob) -> None:
    nonce = (await client.get("/api/auth/nonce")).json()["nonce"]
    msg = build_siwe_message(alice.address, nonce)
    sig = "0x" + Account.sign_message(encode_defunct(text=msg), alice.key).signature.hex()

    # Wrong signer rejected
    bad_sig = "0x" + Account.sign_message(encode_defunct(text=msg), bob.key).signature.hex()
    bad = await client.post("/api/auth/verify", json={"message": msg, "signature": bad_sig})
    assert bad.status_code == 401

    # Valid signer succeeds
    ok = await client.post("/api/auth/verify", json={"message": msg, "signature": sig})
    assert ok.status_code == 200
    token = ok.json()["accessToken"]

    me = await client.get("/api/auth/me", headers={"Authorization": f"Bearer {token}"})
    assert me.status_code == 200
    assert me.json()["address"] == alice.address

    # Nonce replay rejected
    replay = await client.post("/api/auth/verify", json={"message": msg, "signature": sig})
    assert replay.status_code == 401


async def test_siwe_domain_and_chain_enforcement(client: httpx.AsyncClient, alice) -> None:
    nonce = (await client.get("/api/auth/nonce")).json()["nonce"]
    evil_msg = build_siwe_message(alice.address, nonce, domain="phishing.example")
    sig = "0x" + Account.sign_message(encode_defunct(text=evil_msg), alice.key).signature.hex()
    resp = await client.post("/api/auth/verify", json={"message": evil_msg, "signature": sig})
    assert resp.status_code == 401


async def test_ipfs_plaintext_and_encrypted_uploads(client: httpx.AsyncClient, alice) -> None:
    payload = b"ethereum + ipfs verifiable dataset\n"

    # Unauthenticated upload rejected
    unauth = await client.post("/api/ipfs/upload", files={"file": ("data.csv", payload, "text/csv")})
    assert unauth.status_code == 401

    token = await sign_in(client, alice)
    headers = {"Authorization": f"Bearer {token}"}

    # Plaintext upload returns deterministic CIDv1 & SHA-256
    plain = await client.post(
        "/api/ipfs/upload",
        headers=headers,
        files={"file": ("data.csv", payload, "text/csv")},
        data={"encrypt": "false"},
    )
    assert plain.status_code == 201
    p_body = plain.json()
    assert p_body["cid"] == cid_v1_raw(payload)
    assert p_body["contentHash"] == sha256_hex(payload)
    assert p_body["fileSize"] == len(payload)
    assert p_body["encrypted"] is False
    assert p_body["gatewayUrl"] is not None

    # Encrypted upload stores ciphertext (different CID) while preserving plaintext contentHash
    enc = await client.post(
        "/api/ipfs/upload",
        headers=headers,
        files={"file": ("secret.csv", payload, "text/csv")},
        data={"encrypt": "true"},
    )
    assert enc.status_code == 201
    e_body = enc.json()
    assert e_body["cid"] != p_body["cid"]
    assert e_body["contentHash"] == sha256_hex(payload)
    assert e_body["storedSize"] > len(payload)
    assert e_body["encrypted"] is True
    assert e_body["gatewayUrl"] is None

    # Empty file rejected
    empty = await client.post(
        "/api/ipfs/upload",
        headers=headers,
        files={"file": ("empty.txt", b"", "text/plain")},
    )
    assert empty.status_code == 400


async def test_chunked_large_upload_and_range_download(
    client: httpx.AsyncClient,
    fake_chain,
    alice,
) -> None:
    token = await sign_in(client, alice)
    headers = {"Authorization": f"Bearer {token}"}

    # Simulate a 5.6 MB video split into 3 chunks (< 2.5 MB each)
    video_bytes = b"MP4DATA!" * 734_000  # ~5.87 MB
    part0 = video_bytes[:2_500_000]
    part1 = video_bytes[2_500_000:5_000_000]
    part2 = video_bytes[5_000_000:]

    for idx, part in enumerate((part0, part1, part2)):
        resp = await client.post(
            "/api/ipfs/upload/chunk",
            headers=headers,
            data={
                "upload_id": "upload-session-56mb-test",
                "chunk_index": str(idx),
                "total_chunks": "3",
                "filename": "demo.mp4",
                "mime_type": "video/mp4",
                "encrypt": "true",
            },
            files={"chunk": (f"demo.mp4.part{idx}", part, "application/octet-stream")},
        )
        if idx < 2:
            assert resp.status_code == 202
        else:
            assert resp.status_code == 200
            up = resp.json()

    assert up["fileSize"] == len(video_bytes)
    assert up["contentHash"] == sha256_hex(video_bytes)
    assert up["encrypted"] is True

    fake_chain.publish(
        owner=alice.address,
        cid=up["cid"],
        content_hash=up["contentHash"],
        title="AI Video",
        mime_type="video/mp4",
        file_size=up["fileSize"],
        visibility="paid",
        price_wei=500_000_000_000_000_000,
        encrypted=True,
    )
    await client.post("/api/assets/sync")

    # Download via HTTP Range slices
    r1 = await client.get(
        "/api/assets/1/download",
        headers={**headers, "Range": "bytes=0-2499999"},
    )
    assert r1.status_code == 206
    assert r1.headers["X-Etheros-Verified"] == "true"

    r2 = await client.get(
        "/api/assets/1/download",
        headers={**headers, "Range": f"bytes=2500000-{len(video_bytes) - 1}"},
    )
    assert r2.status_code == 206
    assert r1.content + r2.content == video_bytes
