const { expect } = require("chai");
const { ethers } = require("hardhat");
const { loadFixture } = require("@nomicfoundation/hardhat-toolbox/network-helpers");

const Visibility = { Public: 0, Paid: 1, Private: 2 };
const DeliveryMode = { Downloadable: 0, ComputeOnly: 1, Both: 2 };
const AccessKind = { None: 0, Granted: 1, Purchased: 2 };
const CID = "bafkreigh2akiscaildcqabsyg3dfr6chu3fgpregiymsck7e7aqa4s52zy";
const HASH = ethers.sha256(ethers.toUtf8Bytes("hello etheros"));
const PRICE = ethers.parseEther("0.05");
const FEE_BPS = 250; // 2.5%

function params(overrides = {}) {
  return {
    cid: CID,
    contentHash: HASH,
    title: "Climate dataset",
    description: "Daily temperature readings",
    mimeType: "text/csv",
    fileSize: 1024,
    visibility: Visibility.Public,
    deliveryMode: DeliveryMode.Downloadable,
    price: 0,
    encrypted: false,
    ...overrides,
  };
}

async function deployFixture() {
  const [admin, treasury, alice, bob, carol, dave] = await ethers.getSigners();
  const Vault = await ethers.getContractFactory("EtherosDataVault");
  const vault = await Vault.deploy(admin.address, treasury.address, FEE_BPS);
  return { vault, admin, treasury, alice, bob, carol, dave };
}

async function publishedFixture() {
  const ctx = await deployFixture();
  const { vault, alice } = ctx;
  await vault.connect(alice).publishAsset(params()); // 1 public
  await vault
    .connect(alice)
    .publishAsset(params({ visibility: Visibility.Paid, price: PRICE, encrypted: true })); // 2 paid
  await vault.connect(alice).publishAsset(params({ visibility: Visibility.Private, encrypted: true })); // 3 private
  return ctx;
}

describe("EtherosDataVault", function () {
  describe("deployment", function () {
    it("sets owner, fee recipient, fee and version", async function () {
      const { vault, admin, treasury } = await loadFixture(deployFixture);
      expect(await vault.owner()).to.equal(admin.address);
      expect(await vault.feeRecipient()).to.equal(treasury.address);
      expect(await vault.platformFeeBps()).to.equal(FEE_BPS);
      expect(await vault.VERSION()).to.equal("2.0.0");
      expect(await vault.totalAssets()).to.equal(0);
    });

    it("rejects zero fee recipient and excessive fee", async function () {
      const [admin] = await ethers.getSigners();
      const Vault = await ethers.getContractFactory("EtherosDataVault");
      await expect(Vault.deploy(admin.address, ethers.ZeroAddress, 0)).to.be.revertedWithCustomError(
        Vault,
        "InvalidAddress"
      );
      await expect(Vault.deploy(admin.address, admin.address, 1001)).to.be.revertedWithCustomError(
        Vault,
        "FeeTooHigh"
      );
    });
  });

  describe("publishAsset", function () {
    it("stores the asset and emits AssetPublished", async function () {
      const { vault, alice } = await loadFixture(deployFixture);
      await expect(vault.connect(alice).publishAsset(params()))
        .to.emit(vault, "AssetPublished")
        .withArgs(1, alice.address, CID, HASH, Visibility.Public, DeliveryMode.Downloadable, 0, false);

      const a = await vault.getAsset(1);
      expect(a.id).to.equal(1);
      expect(a.owner).to.equal(alice.address);
      expect(a.cid).to.equal(CID);
      expect(a.contentHash).to.equal(HASH);
      expect(a.title).to.equal("Climate dataset");
      expect(a.mimeType).to.equal("text/csv");
      expect(a.fileSize).to.equal(1024);
      expect(a.active).to.equal(true);
      expect(a.createdAt).to.be.greaterThan(0);
      expect(await vault.totalAssets()).to.equal(1);
      expect(await vault.getAssetIdsByOwner(alice.address)).to.deep.equal([1n]);
    });

    it("validates inputs", async function () {
      const { vault, alice } = await loadFixture(deployFixture);
      const v = vault.connect(alice);
      await expect(v.publishAsset(params({ cid: "" }))).to.be.revertedWithCustomError(vault, "InvalidCid");
      await expect(v.publishAsset(params({ cid: "x".repeat(129) }))).to.be.revertedWithCustomError(
        vault,
        "InvalidCid"
      );
      await expect(v.publishAsset(params({ contentHash: ethers.ZeroHash }))).to.be.revertedWithCustomError(
        vault,
        "InvalidContentHash"
      );
      await expect(v.publishAsset(params({ title: "" }))).to.be.revertedWithCustomError(vault, "InvalidTitle");
      await expect(v.publishAsset(params({ description: "d".repeat(2001) }))).to.be.revertedWithCustomError(
        vault,
        "InvalidDescription"
      );
      await expect(v.publishAsset(params({ mimeType: "m".repeat(101) }))).to.be.revertedWithCustomError(
        vault,
        "InvalidMimeType"
      );
      await expect(v.publishAsset(params({ fileSize: 0 }))).to.be.revertedWithCustomError(
        vault,
        "InvalidFileSize"
      );
    });

    it("enforces price rules per visibility", async function () {
      const { vault, alice } = await loadFixture(deployFixture);
      const v = vault.connect(alice);
      await expect(v.publishAsset(params({ visibility: Visibility.Paid, price: 0 }))).to.be.revertedWithCustomError(
        vault,
        "InvalidPrice"
      );
      await expect(v.publishAsset(params({ price: 1 }))).to.be.revertedWithCustomError(vault, "InvalidPrice");
      await expect(
        v.publishAsset(params({ visibility: Visibility.Private, price: 1 }))
      ).to.be.revertedWithCustomError(vault, "InvalidPrice");
    });

    it("is blocked while paused", async function () {
      const { vault, admin, alice } = await loadFixture(deployFixture);
      await vault.connect(admin).pause();
      await expect(vault.connect(alice).publishAsset(params())).to.be.revertedWithCustomError(
        vault,
        "EnforcedPause"
      );
      await vault.connect(admin).unpause();
      await expect(vault.connect(alice).publishAsset(params())).to.emit(vault, "AssetPublished");
    });
  });

  describe("access rules", function () {
    it("public assets are readable by anyone while active", async function () {
      const { vault, alice, bob } = await loadFixture(publishedFixture);
      expect(await vault.hasAccess(1, bob.address)).to.equal(true);
      await vault.connect(alice).setAssetActive(1, false);
      expect(await vault.hasAccess(1, bob.address)).to.equal(false);
      expect(await vault.hasAccess(1, alice.address)).to.equal(true);
    });

    it("paid and private assets are gated", async function () {
      const { vault, alice, bob } = await loadFixture(publishedFixture);
      expect(await vault.hasAccess(2, bob.address)).to.equal(false);
      expect(await vault.hasAccess(3, bob.address)).to.equal(false);
      expect(await vault.hasAccess(2, alice.address)).to.equal(true);
      expect(await vault.hasAccess(3, alice.address)).to.equal(true);
    });

    it("returns false for unknown assets", async function () {
      const { vault, bob } = await loadFixture(publishedFixture);
      expect(await vault.hasAccess(99, bob.address)).to.equal(false);
      await expect(vault.getAsset(99)).to.be.revertedWithCustomError(vault, "AssetNotFound");
    });
  });

  describe("purchaseAccess", function () {
    it("grants access, splits fee and credits proceeds", async function () {
      const { vault, alice, bob, treasury } = await loadFixture(publishedFixture);
      const fee = (PRICE * BigInt(FEE_BPS)) / 10000n;
      await expect(vault.connect(bob).purchaseAccess(2, { value: PRICE }))
        .to.emit(vault, "AccessPurchased")
        .withArgs(2, bob.address, alice.address, PRICE, fee);

      expect(await vault.hasAccess(2, bob.address)).to.equal(true);
      expect(await vault.accessKindOf(2, bob.address)).to.equal(AccessKind.Purchased);
      expect(await vault.pendingWithdrawals(alice.address)).to.equal(PRICE - fee);
      expect(await vault.pendingWithdrawals(treasury.address)).to.equal(fee);
      expect((await vault.getAsset(2)).accessCount).to.equal(1);
    });

    it("supports multiple buyers", async function () {
      const { vault, alice, bob, carol } = await loadFixture(publishedFixture);
      await vault.connect(bob).purchaseAccess(2, { value: PRICE });
      await vault.connect(carol).purchaseAccess(2, { value: PRICE });
      expect((await vault.getAsset(2)).accessCount).to.equal(2);
      const fee = (PRICE * BigInt(FEE_BPS)) / 10000n;
      expect(await vault.pendingWithdrawals(alice.address)).to.equal((PRICE - fee) * 2n);
    });

    it("rejects invalid purchases", async function () {
      const { vault, alice, bob } = await loadFixture(publishedFixture);
      await expect(vault.connect(bob).purchaseAccess(1, { value: 0 })).to.be.revertedWithCustomError(
        vault,
        "NotForSale"
      );
      await expect(vault.connect(bob).purchaseAccess(3, { value: 0 })).to.be.revertedWithCustomError(
        vault,
        "NotForSale"
      );
      await expect(vault.connect(alice).purchaseAccess(2, { value: PRICE })).to.be.revertedWithCustomError(
        vault,
        "OwnerCannotPurchase"
      );
      await expect(vault.connect(bob).purchaseAccess(2, { value: PRICE - 1n }))
        .to.be.revertedWithCustomError(vault, "IncorrectPayment")
        .withArgs(PRICE, PRICE - 1n);
      await expect(vault.connect(bob).purchaseAccess(42, { value: PRICE })).to.be.revertedWithCustomError(
        vault,
        "AssetNotFound"
      );
      await vault.connect(bob).purchaseAccess(2, { value: PRICE });
      await expect(vault.connect(bob).purchaseAccess(2, { value: PRICE })).to.be.revertedWithCustomError(
        vault,
        "AlreadyPurchased"
      );
    });

    it("rejects purchases of inactive assets but keeps prior purchases", async function () {
      const { vault, alice, bob, carol } = await loadFixture(publishedFixture);
      await vault.connect(bob).purchaseAccess(2, { value: PRICE });
      await vault.connect(alice).setAssetActive(2, false);
      await expect(vault.connect(carol).purchaseAccess(2, { value: PRICE })).to.be.revertedWithCustomError(
        vault,
        "AssetInactive"
      );
      expect(await vault.hasAccess(2, bob.address)).to.equal(true);
    });

    it("upgrades a granted wallet to purchased without double counting", async function () {
      const { vault, alice, bob } = await loadFixture(publishedFixture);
      await vault.connect(alice).grantAccess(2, bob.address);
      await vault.connect(bob).purchaseAccess(2, { value: PRICE });
      expect((await vault.getAsset(2)).accessCount).to.equal(1);
      await expect(vault.connect(alice).revokeAccess(2, bob.address)).to.be.revertedWithCustomError(
        vault,
        "NotGranted"
      );
    });
  });

  describe("grant / revoke", function () {
    it("grants and revokes private access", async function () {
      const { vault, alice, bob } = await loadFixture(publishedFixture);
      await expect(vault.connect(alice).grantAccess(3, bob.address))
        .to.emit(vault, "AccessGranted")
        .withArgs(3, alice.address, bob.address);
      expect(await vault.hasAccess(3, bob.address)).to.equal(true);
      expect(await vault.accessKindOf(3, bob.address)).to.equal(AccessKind.Granted);

      await expect(vault.connect(alice).revokeAccess(3, bob.address))
        .to.emit(vault, "AccessRevoked")
        .withArgs(3, alice.address, bob.address);
      expect(await vault.hasAccess(3, bob.address)).to.equal(false);
      expect((await vault.getAsset(3)).accessCount).to.equal(0);
    });

    it("rejects non-owners and invalid grantees", async function () {
      const { vault, alice, bob, carol } = await loadFixture(publishedFixture);
      await expect(vault.connect(bob).grantAccess(3, carol.address))
        .to.be.revertedWithCustomError(vault, "NotAssetOwner")
        .withArgs(3, bob.address);
      await expect(vault.connect(alice).grantAccess(3, ethers.ZeroAddress)).to.be.revertedWithCustomError(
        vault,
        "InvalidAddress"
      );
      await expect(vault.connect(alice).grantAccess(3, alice.address)).to.be.revertedWithCustomError(
        vault,
        "InvalidAddress"
      );
      await vault.connect(alice).grantAccess(3, bob.address);
      await expect(vault.connect(alice).grantAccess(3, bob.address)).to.be.revertedWithCustomError(
        vault,
        "AlreadyHasAccess"
      );
      await expect(vault.connect(alice).revokeAccess(3, carol.address)).to.be.revertedWithCustomError(
        vault,
        "NotGranted"
      );
    });

    it("batch grants skip existing grantees", async function () {
      const { vault, alice, bob, carol, dave } = await loadFixture(publishedFixture);
      await vault.connect(alice).grantAccess(3, bob.address);
      const granted = await vault
        .connect(alice)
        .grantAccessBatch.staticCall(3, [bob.address, carol.address, dave.address]);
      expect(granted).to.equal(2);
      await vault.connect(alice).grantAccessBatch(3, [bob.address, carol.address, dave.address]);
      expect((await vault.getAsset(3)).accessCount).to.equal(3);
      expect(await vault.hasAccess(3, dave.address)).to.equal(true);
    });

    it("rejects empty or oversized batches", async function () {
      const { vault, alice } = await loadFixture(publishedFixture);
      await expect(vault.connect(alice).grantAccessBatch(3, [])).to.be.revertedWithCustomError(
        vault,
        "InvalidBatchSize"
      );
      const many = Array.from({ length: 101 }, () => ethers.Wallet.createRandom().address);
      await expect(vault.connect(alice).grantAccessBatch(3, many)).to.be.revertedWithCustomError(
        vault,
        "InvalidBatchSize"
      );
    });
  });

  describe("updates & status", function () {
    it("updates metadata and price", async function () {
      const { vault, alice } = await loadFixture(publishedFixture);
      const newPrice = ethers.parseEther("0.1");
      await expect(vault.connect(alice).updateAsset(2, "New", "Desc", newPrice))
        .to.emit(vault, "AssetUpdated")
        .withArgs(2, "New", "Desc", newPrice);
      const a = await vault.getAsset(2);
      expect(a.title).to.equal("New");
      expect(a.price).to.equal(newPrice);
      await expect(vault.connect(alice).updateAsset(1, "x", "", 5)).to.be.revertedWithCustomError(
        vault,
        "InvalidPrice"
      );
    });

    it("only owner can update or toggle", async function () {
      const { vault, bob } = await loadFixture(publishedFixture);
      await expect(vault.connect(bob).updateAsset(1, "x", "", 0)).to.be.revertedWithCustomError(
        vault,
        "NotAssetOwner"
      );
      await expect(vault.connect(bob).setAssetActive(1, false)).to.be.revertedWithCustomError(
        vault,
        "NotAssetOwner"
      );
    });

    it("toggles active state and rejects no-ops", async function () {
      const { vault, alice } = await loadFixture(publishedFixture);
      await expect(vault.connect(alice).setAssetActive(1, true)).to.be.revertedWithCustomError(
        vault,
        "StatusUnchanged"
      );
      await expect(vault.connect(alice).setAssetActive(1, false))
        .to.emit(vault, "AssetStatusChanged")
        .withArgs(1, false);
      expect((await vault.getAsset(1)).active).to.equal(false);
    });
  });

  describe("withdraw", function () {
    it("transfers pending proceeds", async function () {
      const { vault, alice, bob } = await loadFixture(publishedFixture);
      await vault.connect(bob).purchaseAccess(2, { value: PRICE });
      const owed = await vault.pendingWithdrawals(alice.address);
      await expect(vault.connect(alice).withdraw()).to.changeEtherBalances(
        [alice, vault],
        [owed, -owed]
      );
      expect(await vault.pendingWithdrawals(alice.address)).to.equal(0);
      await expect(vault.connect(alice).withdraw()).to.be.revertedWithCustomError(vault, "NothingToWithdraw");
    });
  });

  describe("views", function () {
    it("paginates assets", async function () {
      const { vault } = await loadFixture(publishedFixture);
      expect((await vault.getAssets(0, 10)).length).to.equal(3);
      const page = await vault.getAssets(1, 1);
      expect(page.length).to.equal(1);
      expect(page[0].id).to.equal(2);
      expect((await vault.getAssets(3, 10)).length).to.equal(0);
      expect((await vault.getAssets(0, 0)).length).to.equal(0);
    });
  });

  describe("admin", function () {
    it("updates fee and recipient", async function () {
      const { vault, admin, bob } = await loadFixture(deployFixture);
      await expect(vault.connect(admin).setPlatformFee(500)).to.emit(vault, "PlatformFeeUpdated").withArgs(500);
      await expect(vault.connect(admin).setPlatformFee(1001)).to.be.revertedWithCustomError(vault, "FeeTooHigh");
      await expect(vault.connect(admin).setFeeRecipient(bob.address))
        .to.emit(vault, "FeeRecipientUpdated")
        .withArgs(bob.address);
      await expect(vault.connect(admin).setFeeRecipient(ethers.ZeroAddress)).to.be.revertedWithCustomError(
        vault,
        "InvalidAddress"
      );
    });

    it("restricts admin functions to owner", async function () {
      const { vault, bob } = await loadFixture(deployFixture);
      await expect(vault.connect(bob).setPlatformFee(1)).to.be.revertedWithCustomError(
        vault,
        "OwnableUnauthorizedAccount"
      );
      await expect(vault.connect(bob).pause()).to.be.revertedWithCustomError(vault, "OwnableUnauthorizedAccount");
    });
  });

  describe("compute-to-data", function () {
    it("allows authorized buyers to record compute job receipts on ComputeOnly assets", async function () {
      const { vault, alice, bob } = await loadFixture(deployFixture);
      await vault.connect(alice).publishAsset(
        params({
          visibility: Visibility.Paid,
          deliveryMode: DeliveryMode.ComputeOnly,
          price: PRICE,
          encrypted: true,
        })
      );

      const scriptCid = CID;
      const resultCid = CID;
      const resultHash = ethers.sha256(ethers.toUtf8Bytes('{"mean": 42.5}'));

      // Unauthorized Bob cannot record compute job
      await expect(
        vault.connect(bob).recordComputeJob(1, scriptCid, resultCid, resultHash)
      ).to.be.revertedWithCustomError(vault, "AccessDenied");

      // After purchasing, Bob can record a verifiable compute receipt
      await vault.connect(bob).purchaseAccess(1, { value: PRICE });
      await expect(vault.connect(bob).recordComputeJob(1, scriptCid, resultCid, resultHash))
        .to.emit(vault, "ComputeJobRecorded")
        .withArgs(1, 1, bob.address, scriptCid, resultCid, resultHash);
      expect(await vault.totalComputeJobs()).to.equal(1);
    });
  });
});
