from __future__ import annotations

import httpx

from tests.conftest import FakeChainClient, sign_in


async def _upload(client: httpx.AsyncClient, token: str, name: str, data: bytes, *, encrypt: bool) -> dict:
    resp = await client.post(
        "/api/ipfs/upload",
        headers={"Authorization": f"Bearer {token}"},
        files={"file": (name, data, "text/plain")},
        data={"encrypt": "true" if encrypt else "false"},
    )
    assert resp.status_code == 201
    return resp.json()


async def test_public_paid_and_private_lifecycle(
    client: httpx.AsyncClient,
    fake_chain: FakeChainClient,
    alice,
    bob,
    carol,
) -> None:
    alice_token = await sign_in(client, alice)
    bob_token = await sign_in(client, bob)
    carol_token = await sign_in(client, carol)

    # 1. Public asset
    pub_bytes = b"open climate observations 2026"
    pub_up = await _upload(client, alice_token, "climate.txt", pub_bytes, encrypt=False)
    fake_chain.publish(
        owner=alice.address,
        cid=pub_up["cid"],
        content_hash=pub_up["contentHash"],
        title="Open Climate Data",
        description="Public sensor archive",
        file_size=pub_up["fileSize"],
        visibility="public",
        encrypted=False,
    )

    # 2. Paid encrypted asset
    paid_bytes = b"premium order-book tick dataset"
    paid_up = await _upload(client, alice_token, "ticks.txt", paid_bytes, encrypt=True)
    fake_chain.publish(
        owner=alice.address,
        cid=paid_up["cid"],
        content_hash=paid_up["contentHash"],
        title="Premium Tick Data",
        description="High-frequency order book",
        file_size=paid_up["fileSize"],
        visibility="paid",
        price_wei=50_000_000_000_000_000,
        encrypted=True,
    )

    # 3. Private encrypted asset
    priv_bytes = b"confidential medical study"
    priv_up = await _upload(client, alice_token, "study.txt", priv_bytes, encrypt=True)
    fake_chain.publish(
        owner=alice.address,
        cid=priv_up["cid"],
        content_hash=priv_up["contentHash"],
        title="Private Medical Study",
        description="Encrypted cohort dataset",
        file_size=priv_up["fileSize"],
        visibility="private",
        encrypted=True,
    )

    sync = await client.post("/api/assets/sync")
    assert sync.status_code == 200
    assert sync.json()["applied"] == 3

    # Listing & search
    listing = await client.get("/api/assets")
    assert listing.json()["total"] == 3
    filtered = await client.get("/api/assets", params={"q": "Medical", "visibility": "private"})
    assert filtered.json()["total"] == 1
    assert filtered.json()["items"][0]["id"] == 3

    # Public asset is downloadable & verifiable anonymously
    pub_dl = await client.get("/api/assets/1/download")
    assert pub_dl.status_code == 200
    assert pub_dl.content == pub_bytes
    assert pub_dl.headers["X-Etheros-Verified"] == "true"

    pub_verify = await client.get("/api/assets/1/verify")
    assert pub_verify.status_code == 200
    assert pub_verify.json()["verified"] is True

    # Paid asset blocks anonymous (401) and non-buyer Bob (403) until purchased
    assert (await client.get("/api/assets/2/download")).status_code == 401
    assert (
        await client.get("/api/assets/2/download", headers={"Authorization": f"Bearer {bob_token}"})
    ).status_code == 403

    fake_chain.purchase(2, bob.address)
    await client.post("/api/assets/sync")

    paid_dl = await client.get("/api/assets/2/download", headers={"Authorization": f"Bearer {bob_token}"})
    assert paid_dl.status_code == 200
    assert paid_dl.content == paid_bytes

    # Private asset: Alice grants Carol, Carol downloads decrypted file, Alice revokes, Carol loses access
    assert (
        await client.get("/api/assets/3/download", headers={"Authorization": f"Bearer {carol_token}"})
    ).status_code == 403

    fake_chain.grant(3, carol.address)
    await client.post("/api/assets/sync")

    grants = (await client.get("/api/assets/3/grants")).json()
    assert len(grants) == 1
    assert grants[0]["account"] == carol.address

    priv_dl = await client.get("/api/assets/3/download", headers={"Authorization": f"Bearer {carol_token}"})
    assert priv_dl.status_code == 200
    assert priv_dl.content == priv_bytes

    fake_chain.revoke(3, carol.address)
    await client.post("/api/assets/sync")

    revoked_dl = await client.get(
        "/api/assets/3/download", headers={"Authorization": f"Bearer {carol_token}"}
    )
    assert revoked_dl.status_code == 403

    # Vault endpoints reflect owned, purchased and pending withdrawals
    alice_vault = (await client.get("/api/vault", headers={"Authorization": f"Bearer {alice_token}"})).json()
    assert len(alice_vault["owned"]) == 3
    assert alice_vault["pendingWithdrawalsWei"] == "50000000000000000"

    bob_vault = (await client.get("/api/vault", headers={"Authorization": f"Bearer {bob_token}"})).json()
    assert len(bob_vault["purchased"]) == 1
    assert bob_vault["purchased"][0]["id"] == 2

    # Activity & stats
    events = (await client.get("/api/activity")).json()
    assert len(events) == 6
    stats = (await client.get("/api/stats")).json()
    assert stats["totalAssets"] == 3
    assert stats["publicAssets"] == 1
    assert stats["paidAssets"] == 1
    assert stats["privateAssets"] == 1
    assert stats["totalEvents"] == 6
