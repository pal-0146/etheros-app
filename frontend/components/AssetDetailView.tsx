"use client";

import Link from "next/link";
import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { isAddress, parseEther } from "viem";
import { useAccount, useChainId, usePublicClient, useWriteContract } from "wagmi";
import { api, type VerifyDto } from "@/lib/api";
import { useAuth } from "@/lib/auth";
import { etherosDataVaultAbi, formatBytes, formatWei, getVaultAddress, shortAddr } from "@/lib/contract";
import { useWalletGuideModal, useWalletReadiness } from "@/components/WalletOnboarding";

export function AssetDetailView({ assetId }: { assetId: number }) {
  const queryClient = useQueryClient();
  const { address, isConnected, chainId: walletChainId } = useAccount();
  const fallbackChainId = useChainId();
  const chainId = isConnected && walletChainId ? walletChainId : fallbackChainId;
  const publicClient = usePublicClient({ chainId });
  const { writeContractAsync } = useWriteContract();
  const { token, isAuthenticated, signIn } = useAuth();
  const readiness = useWalletReadiness();
  const { openGuide } = useWalletGuideModal();

  const vaultAddress = getVaultAddress(chainId);

  const [verifyResult, setVerifyResult] = useState<VerifyDto | null>(null);
  const [verifying, setVerifying] = useState(false);
  const [downloading, setDownloading] = useState(false);
  const [txBusy, setTxBusy] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<{ kind: "ok" | "err"; text: string } | null>(null);

  const [grantInput, setGrantInput] = useState("");
  const [editTitle, setEditTitle] = useState("");
  const [editDesc, setEditDesc] = useState("");
  const [editPrice, setEditPrice] = useState("");
  const [editing, setEditing] = useState(false);

  const assetQuery = useQuery({
    queryKey: ["asset", assetId],
    queryFn: () => api.getAsset(assetId),
  });

  const accessQuery = useQuery({
    queryKey: ["access", assetId, address, token],
    queryFn: () => api.checkAccess(assetId, address, token),
    enabled: assetQuery.isSuccess,
  });

  const grantsQuery = useQuery({
    queryKey: ["grants", assetId],
    queryFn: () => api.listGrants(assetId),
    enabled: assetQuery.isSuccess,
  });

  const activityQuery = useQuery({
    queryKey: ["activity", "asset", assetId],
    queryFn: () => api.listActivity({ assetId, limit: 15 }),
    enabled: assetQuery.isSuccess,
  });

  async function refreshAll() {
    await api.syncAssets().catch(() => {});
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: ["asset", assetId] }),
      queryClient.invalidateQueries({ queryKey: ["access", assetId] }),
      queryClient.invalidateQueries({ queryKey: ["grants", assetId] }),
      queryClient.invalidateQueries({ queryKey: ["activity", "asset", assetId] }),
      queryClient.invalidateQueries({ queryKey: ["vault"] }),
      queryClient.invalidateQueries({ queryKey: ["assets"] }),
    ]);
  }

  async function ensureToken(needAuth: boolean): Promise<string | null> {
    if (!needAuth) return token;
    if (!readiness.hasWalletExtension || !isConnected) {
      openGuide();
      throw new Error(
        !readiness.hasWalletExtension
          ? "Install a browser wallet first (Step 1 in the setup guide)."
          : "Connect your wallet first (Step 2 in the setup guide)."
      );
    }
    if (isAuthenticated && token) return token;
    return await signIn();
  }

  async function handleVerify() {
    if (!assetQuery.data) return;
    setFeedback(null);
    setVerifying(true);
    try {
      const jwt = await ensureToken(assetQuery.data.encrypted);
      const res = await api.verifyIntegrity(assetId, jwt);
      setVerifyResult(res);
    } catch (err) {
      setFeedback({ kind: "err", text: err instanceof Error ? err.message : "Verification failed" });
    } finally {
      setVerifying(false);
    }
  }

  async function handleDownload() {
    const asset = assetQuery.data;
    if (!asset) return;
    setFeedback(null);
    setDownloading(true);
    try {
      const needAuth = asset.visibility !== "public" || asset.encrypted;
      const jwt = await ensureToken(needAuth);
      const result = await api.downloadAsset(
        asset.id,
        asset.filename || `etheros-asset-${asset.id}`,
        jwt,
        asset.fileSize
      );
      setFeedback({
        kind: "ok",
        text: `Downloaded "${result.filename}" (${
          result.verified ? "SHA-256 verified against Ethereum" : "unverified"
        }).`,
      });
    } catch (err) {
      setFeedback({ kind: "err", text: err instanceof Error ? err.message : "Download failed" });
    } finally {
      setDownloading(false);
    }
  }

  async function runTx(label: string, fn: () => Promise<`0x${string}`>) {
    setFeedback(null);
    setTxBusy(label);
    try {
      const hash = await fn();
      if (publicClient) {
        await publicClient.waitForTransactionReceipt({ hash });
      }
      await refreshAll();
      setFeedback({ kind: "ok", text: `${label} confirmed on-chain.` });
    } catch (err) {
      setFeedback({ kind: "err", text: err instanceof Error ? err.message : `${label} failed` });
    } finally {
      setTxBusy(null);
    }
  }

  if (assetQuery.isLoading) {
    return <div className="h-72 animate-pulse rounded-2xl bg-white dark:bg-slate-900" />;
  }

  if (assetQuery.isError || !assetQuery.data) {
    return (
      <div className="rounded-2xl border border-rose-500/30 bg-rose-500/10 p-6 text-sm">
        <div className="font-semibold text-rose-700 dark:text-rose-300">Asset #{assetId} not found</div>
        <Link href="/" className="mt-3 inline-block text-indigo-600 hover:underline dark:text-indigo-400">
          ← Back to Explorer
        </Link>
      </div>
    );
  }

  const asset = assetQuery.data;
  const isOwner = Boolean(address && address.toLowerCase() === asset.owner.toLowerCase());
  const hasAccess = isOwner || Boolean(accessQuery.data?.hasAccess);
  const accessKind = isOwner ? "owner" : accessQuery.data?.kind ?? "none";

  function openEditor() {
    setEditTitle(asset.title);
    setEditDesc(asset.description);
    setEditPrice(asset.visibility === "paid" ? formatWei(asset.priceWei) : "0");
    setEditing(true);
  }

  async function handleGrantSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!vaultAddress) return;
    const raw = grantInput
      .split(/[\s,;]+/)
      .map((s) => s.trim())
      .filter(Boolean);
    if (raw.length === 0 || raw.some((a) => !isAddress(a))) {
      setFeedback({ kind: "err", text: "Enter one or more valid 0x Ethereum wallet addresses." });
      return;
    }
    const targets = raw as `0x${string}`[];
    await runTx(targets.length === 1 ? "Grant access" : `Batch grant (${targets.length})`, () =>
      targets.length === 1
        ? writeContractAsync({
            address: vaultAddress,
            abi: etherosDataVaultAbi,
            functionName: "grantAccess",
            args: [BigInt(asset.id), targets[0]],
          })
        : writeContractAsync({
            address: vaultAddress,
            abi: etherosDataVaultAbi,
            functionName: "grantAccessBatch",
            args: [BigInt(asset.id), targets],
          })
    );
    setGrantInput("");
  }

  async function handleUpdateSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!vaultAddress) return;
    const nextPrice = asset.visibility === "paid" ? parseEther(editPrice || "0") : 0n;
    await runTx("Update asset", () =>
      writeContractAsync({
        address: vaultAddress,
        abi: etherosDataVaultAbi,
        functionName: "updateAsset",
        args: [BigInt(asset.id), editTitle.trim(), editDesc.trim(), nextPrice],
      })
    );
    setEditing(false);
  }

  return (
    <div className="space-y-6">
      <Link
        href="/"
        className="inline-flex items-center text-xs font-medium text-slate-500 hover:text-slate-900 dark:hover:text-white"
      >
        ← Back to Explorer
      </Link>

      <div className="grid gap-6 lg:grid-cols-[1fr_360px]">
        {/* Primary Info */}
        <div className="space-y-6">
          <div className="rounded-2xl border border-slate-200 bg-white p-6 shadow-sm dark:border-slate-800 dark:bg-slate-900/70">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex flex-wrap items-center gap-2">
                <span className="rounded-full bg-indigo-500/10 px-3 py-0.5 text-xs font-semibold capitalize text-indigo-700 dark:text-indigo-300">
                  {asset.visibility}
                </span>
                {asset.deliveryMode === "compute_only" && (
                  <span className="rounded-full bg-cyan-500/15 px-2.5 py-0.5 text-xs font-semibold text-cyan-700 dark:text-cyan-300">
                    Compute-Only (No Raw Download)
                  </span>
                )}
                {asset.deliveryMode === "both" && (
                  <span className="rounded-full bg-violet-500/15 px-2.5 py-0.5 text-xs font-semibold text-violet-700 dark:text-violet-300">
                    Download + Compute
                  </span>
                )}
                {asset.encrypted && (
                  <span className="rounded-full bg-slate-100 px-2.5 py-0.5 text-xs font-medium text-slate-700 dark:bg-slate-800 dark:text-slate-300">
                    AES-256-GCM Encrypted
                  </span>
                )}
                <span
                  className={`rounded-full px-2.5 py-0.5 text-xs font-medium ${
                    asset.active
                      ? "bg-emerald-500/10 text-emerald-700 dark:text-emerald-300"
                      : "bg-rose-500/10 text-rose-700 dark:text-rose-300"
                  }`}
                >
                  {asset.active ? "Active" : "Delisted"}
                </span>
              </div>
              <span className="font-mono text-xs text-slate-400">Asset #{asset.id}</span>
            </div>

            <h1 className="mt-3 text-2xl font-bold tracking-tight">{asset.title}</h1>
            <p className="mt-2 whitespace-pre-wrap text-sm text-slate-600 dark:text-slate-300">
              {asset.description || "No additional description provided."}
            </p>

            {/* Cryptographic Proofs */}
            <div className="mt-6 space-y-2.5 rounded-xl border border-slate-200/80 bg-slate-50 p-4 font-mono text-xs dark:border-slate-800 dark:bg-slate-950/60">
              <div>
                <div className="text-[11px] uppercase tracking-wider text-slate-400">IPFS CIDv1</div>
                <div className="mt-0.5 break-all text-slate-800 dark:text-slate-200">{asset.cid}</div>
              </div>
              <div>
                <div className="text-[11px] uppercase tracking-wider text-slate-400">
                  On-Chain SHA-256 Content Hash
                </div>
                <div className="mt-0.5 break-all text-slate-800 dark:text-slate-200">
                  {asset.contentHash}
                </div>
              </div>
              <div className="grid grid-cols-2 gap-2 pt-2 text-slate-600 sm:grid-cols-4 dark:text-slate-400">
                <div>
                  <span className="block text-[10px] uppercase text-slate-400">Owner</span>
                  {shortAddr(asset.owner)}
                </div>
                <div>
                  <span className="block text-[10px] uppercase text-slate-400">Size</span>
                  {formatBytes(asset.fileSize)}
                </div>
                <div>
                  <span className="block text-[10px] uppercase text-slate-400">MIME</span>
                  {asset.mimeType}
                </div>
                <div>
                  <span className="block text-[10px] uppercase text-slate-400">Authorizations</span>
                  {asset.accessCount}
                </div>
              </div>
            </div>

            {verifyResult && (
              <div
                className={`mt-4 rounded-xl border p-3.5 text-xs ${
                  verifyResult.verified
                    ? "border-emerald-500/30 bg-emerald-500/10 text-emerald-800 dark:text-emerald-300"
                    : "border-rose-500/30 bg-rose-500/10 text-rose-800 dark:text-rose-300"
                }`}
              >
                <div className="font-semibold">
                  {verifyResult.verified
                    ? "Integrity Verified — IPFS payload matches on-chain SHA-256"
                    : "Integrity Failure — Hash mismatch!"}
                </div>
                <div className="mt-1 break-all font-mono">Computed: {verifyResult.actualHash}</div>
              </div>
            )}
          </div>

          {/* Owner Controls */}
          {isOwner && (
            <div className="space-y-4 rounded-2xl border border-indigo-500/30 bg-white p-6 shadow-sm dark:bg-slate-900/70">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <h2 className="text-base font-semibold">Owner Access & Listing Manager</h2>
                  <p className="text-xs text-slate-500 dark:text-slate-400">
                    Grant or revoke wallet permissions, edit metadata, or delist this asset.
                  </p>
                </div>
                <div className="flex gap-2">
                  <button
                    type="button"
                    onClick={openEditor}
                    className="rounded-xl border border-slate-200 px-3 py-1.5 text-xs font-medium hover:bg-slate-50 dark:border-slate-700 dark:hover:bg-slate-800"
                  >
                    Edit Metadata
                  </button>
                  <button
                    type="button"
                    disabled={Boolean(txBusy) || !vaultAddress}
                    onClick={() =>
                      vaultAddress &&
                      void runTx(asset.active ? "Delist asset" : "Relist asset", () =>
                        writeContractAsync({
                          address: vaultAddress,
                          abi: etherosDataVaultAbi,
                          functionName: "setAssetActive",
                          args: [BigInt(asset.id), !asset.active],
                        })
                      )
                    }
                    className="rounded-xl border border-slate-200 px-3 py-1.5 text-xs font-medium hover:bg-slate-50 dark:border-slate-700 dark:hover:bg-slate-800"
                  >
                    {asset.active ? "Delist" : "Relist"}
                  </button>
                </div>
              </div>

              {editing && (
                <form
                  onSubmit={handleUpdateSubmit}
                  className="space-y-3 rounded-xl border border-slate-200 p-4 dark:border-slate-800"
                >
                  <input
                    type="text"
                    required
                    value={editTitle}
                    onChange={(e) => setEditTitle(e.target.value)}
                    placeholder="Title"
                    className="w-full rounded-xl border border-slate-200 bg-transparent px-3 py-1.5 text-sm dark:border-slate-700"
                  />
                  <textarea
                    rows={2}
                    value={editDesc}
                    onChange={(e) => setEditDesc(e.target.value)}
                    placeholder="Description"
                    className="w-full rounded-xl border border-slate-200 bg-transparent px-3 py-1.5 text-sm dark:border-slate-700"
                  />
                  {asset.visibility === "paid" && (
                    <input
                      type="text"
                      value={editPrice}
                      onChange={(e) => setEditPrice(e.target.value)}
                      placeholder="Price in ETH"
                      className="w-full rounded-xl border border-slate-200 bg-transparent px-3 py-1.5 text-sm dark:border-slate-700"
                    />
                  )}
                  <div className="flex gap-2">
                    <button
                      type="submit"
                      disabled={Boolean(txBusy)}
                      className="rounded-xl bg-indigo-600 px-3.5 py-1.5 text-xs font-semibold text-white"
                    >
                      Save On-Chain
                    </button>
                    <button
                      type="button"
                      onClick={() => setEditing(false)}
                      className="rounded-xl border border-slate-200 px-3 py-1.5 text-xs dark:border-slate-700"
                    >
                      Cancel
                    </button>
                  </div>
                </form>
              )}

              <form onSubmit={handleGrantSubmit} className="flex flex-col gap-2 sm:flex-row">
                <input
                  type="text"
                  value={grantInput}
                  onChange={(e) => setGrantInput(e.target.value)}
                  placeholder="Grant wallet(s): 0xabc…, 0xdef… (single or comma-separated batch)"
                  className="flex-1 rounded-xl border border-slate-200 bg-transparent px-3.5 py-2 text-xs font-mono outline-none focus:border-indigo-500 dark:border-slate-700"
                />
                <button
                  type="submit"
                  disabled={Boolean(txBusy) || !vaultAddress || !grantInput.trim()}
                  className="rounded-xl bg-slate-900 px-4 py-2 text-xs font-semibold text-white disabled:opacity-50 dark:bg-white dark:text-slate-900"
                >
                  Grant Access
                </button>
              </form>

              {grantsQuery.data && grantsQuery.data.length > 0 && (
                <div className="divide-y divide-slate-100 rounded-xl border border-slate-200 dark:divide-slate-800 dark:border-slate-800">
                  {grantsQuery.data.map((g) => (
                    <div
                      key={g.account}
                      className="flex items-center justify-between px-3.5 py-2.5 text-xs"
                    >
                      <div className="flex items-center gap-2">
                        <span className="font-mono">{g.account}</span>
                        <span className="rounded-full bg-slate-100 px-2 py-0.5 capitalize dark:bg-slate-800">
                          {g.kind}
                        </span>
                      </div>
                      {g.kind === "granted" && vaultAddress && (
                        <button
                          type="button"
                          disabled={Boolean(txBusy)}
                          onClick={() =>
                            void runTx("Revoke access", () =>
                              writeContractAsync({
                                address: vaultAddress,
                                abi: etherosDataVaultAbi,
                                functionName: "revokeAccess",
                                args: [BigInt(asset.id), g.account],
                              })
                            )
                          }
                          className="text-rose-600 hover:underline dark:text-rose-400"
                        >
                          Revoke
                        </button>
                      )}
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}

          {/* Audit Log */}
          {activityQuery.data && activityQuery.data.length > 0 && (
            <div className="rounded-2xl border border-slate-200 bg-white p-6 dark:border-slate-800 dark:bg-slate-900/70">
              <h2 className="text-sm font-semibold uppercase tracking-wider text-slate-500">
                Asset Audit Trail
              </h2>
              <div className="mt-3 divide-y divide-slate-100 dark:divide-slate-800">
                {activityQuery.data.map((ev) => (
                  <div key={ev.id} className="flex items-center justify-between py-2 text-xs">
                    <div>
                      <span className="font-mono font-medium">{ev.eventType}</span>
                      {ev.actor && <span className="ml-2 text-slate-500">{shortAddr(ev.actor)}</span>}
                      {ev.counterparty && (
                        <span className="ml-1 text-slate-500">→ {shortAddr(ev.counterparty)}</span>
                      )}
                    </div>
                    <span className="font-mono text-slate-400">Block #{ev.blockNumber}</span>
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>

        {/* Action Sidebar */}
        <aside className="space-y-4">
          <div className="rounded-2xl border border-slate-200 bg-white p-6 shadow-sm dark:border-slate-800 dark:bg-slate-900/70">
            <div className="text-xs font-semibold uppercase tracking-wider text-slate-400">
              Access Status
            </div>
            <div className="mt-1 flex items-baseline justify-between">
              <span className="text-lg font-bold capitalize">
                {hasAccess ? `Authorized (${accessKind})` : "Locked"}
              </span>
              {asset.visibility === "paid" && (
                <span className="text-base font-semibold text-indigo-600 dark:text-indigo-400">
                  {formatWei(asset.priceWei)} ETH
                </span>
              )}
            </div>

            {feedback && (
              <div
                className={`mt-4 rounded-xl border p-3 text-xs ${
                  feedback.kind === "ok"
                    ? "border-emerald-500/30 bg-emerald-500/10 text-emerald-800 dark:text-emerald-300"
                    : "border-rose-500/30 bg-rose-500/10 text-rose-800 dark:text-rose-300"
                }`}
              >
                {feedback.text}
              </div>
            )}

            {readiness.mounted &&
              (asset.visibility !== "public" || asset.encrypted) &&
              (!readiness.hasWalletExtension || !isConnected || !readiness.isSupportedChain) && (
                <div className="mt-4 rounded-xl border border-amber-500/30 bg-amber-500/10 p-3 text-xs text-amber-900 dark:text-amber-200">
                  <div className="font-semibold">
                    {!readiness.hasWalletExtension
                      ? "Step 1: Wallet Extension Required"
                      : !isConnected
                      ? "Step 2: Connect Your Wallet"
                      : "Step 3: Switch Wallet Network"}
                  </div>
                  <p className="mt-1 opacity-90">
                    {!readiness.hasWalletExtension
                      ? "Install Rabby, MetaMask, Coinbase, Phantom, or Brave to purchase or decrypt protected files."
                      : !isConnected
                      ? "Connect your wallet to verify on-chain permissions or purchase access."
                      : readiness.isLocalHost
                      ? "Switch your wallet to Localhost 8545 or Sepolia to interact with this contract."
                      : "Switch your wallet to Ethereum Sepolia Testnet to interact with this contract."}
                  </p>
                  <button
                    type="button"
                    onClick={() =>
                      !readiness.hasWalletExtension
                        ? openGuide()
                        : !isConnected
                        ? readiness.openConnect()
                        : readiness.isLocalHost
                        ? void readiness.addOrSwitchLocalNetwork()
                        : void readiness.switchToSepolia()
                    }
                    className="mt-2 rounded-lg bg-amber-600 px-3 py-1 font-semibold text-white hover:bg-amber-500"
                  >
                    {!readiness.hasWalletExtension
                      ? "Open Wallet Install Guide"
                      : !isConnected
                      ? "Connect Wallet"
                      : readiness.isLocalHost
                      ? "Switch to Localhost 8545"
                      : "Switch to Sepolia Testnet"}
                  </button>
                </div>
              )}

            <div className="mt-5 space-y-2.5">
              {hasAccess ? (
                <>
                  {(asset.deliveryMode !== "compute_only" || isOwner) && (
                    <button
                      type="button"
                      onClick={handleDownload}
                      disabled={downloading}
                      className="w-full rounded-xl bg-indigo-600 px-4 py-2.5 text-sm font-semibold text-white shadow-sm transition hover:bg-indigo-500 disabled:opacity-50"
                    >
                      {downloading
                        ? "Verifying SHA-256 & streaming…"
                        : asset.encrypted
                        ? "Decrypt & Download Verified File"
                        : "Download Verified File"}
                    </button>
                  )}

                  {(asset.deliveryMode === "compute_only" ||
                    asset.deliveryMode === "both" ||
                    isOwner) && (
                    <Link
                      href={`/vault?tab=compute&assetId=${asset.id}`}
                      className="block w-full rounded-xl bg-cyan-600 px-4 py-2.5 text-center text-sm font-semibold text-white shadow-sm transition hover:bg-cyan-500"
                    >
                      Run Script in Compute Studio →
                    </Link>
                  )}

                  {asset.deliveryMode === "compute_only" && !isOwner && (
                    <p className="text-[11px] text-slate-500 dark:text-slate-400">
                      Raw download is disabled by the dataset owner. Execute your Python scripts or
                      models in Compute Studio and receive only verified outputs.
                    </p>
                  )}
                </>
              ) : asset.visibility === "paid" && asset.active ? (
                <button
                  type="button"
                  disabled={Boolean(txBusy)}
                  onClick={() => {
                    if (!readiness.hasWalletExtension) {
                      openGuide();
                      return;
                    }
                    if (!isConnected) {
                      readiness.openConnect();
                      return;
                    }
                    if (!readiness.isSupportedChain || !vaultAddress) {
                      openGuide();
                      return;
                    }
                    void runTx("Purchase access", () =>
                      writeContractAsync({
                        address: vaultAddress,
                        abi: etherosDataVaultAbi,
                        functionName: "purchaseAccess",
                        args: [BigInt(asset.id)],
                        value: BigInt(asset.priceWei),
                      })
                    );
                  }}
                  className="w-full rounded-xl bg-indigo-600 px-4 py-2.5 text-sm font-semibold text-white shadow-sm transition hover:bg-indigo-500 disabled:opacity-50"
                >
                  {txBusy
                    ? `${txBusy}…`
                    : !readiness.hasWalletExtension
                    ? `Install Wallet to Buy (${formatWei(asset.priceWei)} ETH)`
                    : !isConnected
                    ? `Connect Wallet to Buy (${formatWei(asset.priceWei)} ETH)`
                    : `Buy Access (${formatWei(asset.priceWei)} ETH)`}
                </button>
              ) : (
                <div className="rounded-xl border border-slate-200 p-3 text-xs text-slate-500 dark:border-slate-800">
                  {asset.visibility === "private"
                    ? "This private asset requires an on-chain grant from the owner."
                    : "This asset is currently delisted."}
                </div>
              )}

              <button
                type="button"
                onClick={handleVerify}
                disabled={verifying || (asset.encrypted && !hasAccess)}
                className="w-full rounded-xl border border-slate-200 px-4 py-2 text-xs font-semibold text-slate-700 transition hover:bg-slate-50 disabled:opacity-50 dark:border-slate-700 dark:text-slate-200 dark:hover:bg-slate-800"
              >
                {verifying ? "Checking IPFS integrity…" : "Verify IPFS SHA-256 Proof"}
              </button>
            </div>
          </div>
        </aside>
      </div>
    </div>
  );
}
