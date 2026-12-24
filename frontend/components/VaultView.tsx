"use client";

import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { useEffect, useMemo, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useAccount, useChainId, usePublicClient, useWriteContract } from "wagmi";
import { AssetCard } from "@/components/AssetCard";
import { ComputeStudio } from "@/components/ComputeStudio";
import { WalletSetupStepper } from "@/components/WalletOnboarding";
import { api } from "@/lib/api";
import { useAuth } from "@/lib/auth";
import { etherosDataVaultAbi, formatWei, getVaultAddress } from "@/lib/contract";

export function VaultView() {
  const queryClient = useQueryClient();
  const { address, isConnected, chainId: walletChainId } = useAccount();
  const fallbackChainId = useChainId();
  const chainId = isConnected && walletChainId ? walletChainId : fallbackChainId;
  const publicClient = usePublicClient();
  const { writeContractAsync } = useWriteContract();
  const { token } = useAuth();

  const searchParams = useSearchParams();
  const initialTab = searchParams.get("tab") === "compute" ? "compute" : "owned";
  const initialAssetId = Number(searchParams.get("assetId") || 0) || undefined;

  const vaultAddress = getVaultAddress(chainId);
  const [tab, setTab] = useState<"owned" | "purchased" | "shared" | "compute">(initialTab);
  const [withdrawing, setWithdrawing] = useState(false);
  const [statusMsg, setStatusMsg] = useState<string | null>(null);

  useEffect(() => {
    if (searchParams.get("tab") === "compute") setTab("compute");
  }, [searchParams]);

  const vaultQuery = useQuery({
    queryKey: ["vault", address, token],
    queryFn: () => api.getVault(address, token),
    enabled: Boolean(address),
    refetchInterval: 10_000,
  });

  const vaultData = vaultQuery.data;
  const allPortfolioDatasets = useMemo(() => {
    const map = new Map<number, NonNullable<typeof vaultData>["owned"][number]>();
    for (const list of [
      vaultData?.purchased ?? [],
      vaultData?.shared ?? [],
      vaultData?.owned ?? [],
    ]) {
      for (const item of list) map.set(item.id, item);
    }
    return Array.from(map.values());
  }, [vaultData]);

  if (!isConnected || !address) {
    return (
      <div className="mx-auto max-w-2xl space-y-4">
        <div>
          <h1 className="text-xl font-bold tracking-tight">Open Your Personal Data Vault</h1>
          <p className="mt-1 text-sm text-slate-500 dark:text-slate-400">
            Follow the steps below to install or connect any Ethereum wallet and view your
            published datasets, purchased passes, private shares, and claimable ETH proceeds.
          </p>
        </div>
        <WalletSetupStepper requireSiwe={false} compactWhenReady={false} />
      </div>
    );
  }

  const pendingWei = BigInt(vaultQuery.data?.pendingWithdrawalsWei || "0");
  const items =
    tab === "owned"
      ? vaultQuery.data?.owned ?? []
      : tab === "purchased"
      ? vaultQuery.data?.purchased ?? []
      : vaultQuery.data?.shared ?? [];

  async function handleWithdraw() {
    if (!vaultAddress || pendingWei <= 0n) return;
    setWithdrawing(true);
    setStatusMsg(null);
    try {
      const hash = await writeContractAsync({
        address: vaultAddress,
        abi: etherosDataVaultAbi,
        functionName: "withdraw",
      });
      if (publicClient) {
        await publicClient.waitForTransactionReceipt({ hash });
      }
      await api.syncAssets().catch(() => {});
      await queryClient.invalidateQueries({ queryKey: ["vault"] });
      setStatusMsg("Proceeds withdrawn to your wallet.");
    } catch (err) {
      setStatusMsg(err instanceof Error ? err.message : "Withdrawal failed");
    } finally {
      setWithdrawing(false);
    }
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-col justify-between gap-4 rounded-2xl border border-slate-200 bg-white p-6 shadow-sm sm:flex-row sm:items-center dark:border-slate-800 dark:bg-slate-900/70">
        <div>
          <h1 className="text-xl font-bold tracking-tight">My Data Vault</h1>
          <p className="mt-0.5 font-mono text-xs text-slate-500">{address}</p>
        </div>

        <div className="flex items-center gap-4 rounded-xl border border-slate-200 bg-slate-50 px-4 py-3 dark:border-slate-800 dark:bg-slate-950/60">
          <div>
            <div className="text-[11px] uppercase tracking-wider text-slate-400">
              Claimable Proceeds
            </div>
            <div className="text-lg font-bold">{formatWei(pendingWei)} ETH</div>
          </div>
          <button
            type="button"
            disabled={pendingWei <= 0n || withdrawing || !vaultAddress}
            onClick={handleWithdraw}
            className="rounded-xl bg-indigo-600 px-3.5 py-2 text-xs font-semibold text-white shadow-sm transition hover:bg-indigo-500 disabled:opacity-40"
          >
            {withdrawing ? "Withdrawing…" : "Withdraw"}
          </button>
        </div>
      </div>

      {statusMsg && (
        <div className="rounded-xl border border-indigo-500/30 bg-indigo-500/10 p-3 text-xs text-indigo-800 dark:text-indigo-200">
          {statusMsg}
        </div>
      )}

      {/* Tabs */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap gap-1.5">
          {(
            [
              { id: "owned", label: `Published (${vaultQuery.data?.owned.length ?? 0})` },
              { id: "purchased", label: `Purchased (${vaultQuery.data?.purchased.length ?? 0})` },
              { id: "shared", label: `Shared With Me (${vaultQuery.data?.shared.length ?? 0})` },
              { id: "compute", label: "Compute Studio" },
            ] as const
          ).map((t) => (
            <button
              key={t.id}
              type="button"
              onClick={() => setTab(t.id)}
              className={`rounded-xl px-3.5 py-1.5 text-sm font-medium transition ${
                tab === t.id
                  ? t.id === "compute"
                    ? "bg-cyan-600 text-white"
                    : "bg-slate-900 text-white dark:bg-white dark:text-slate-950"
                  : "border border-slate-200 bg-white text-slate-600 hover:bg-slate-100 dark:border-slate-800 dark:bg-slate-900 dark:text-slate-300"
              }`}
            >
              {t.label}
            </button>
          ))}
        </div>

        <Link
          href="/share"
          className="rounded-xl bg-indigo-600 px-4 py-2 text-xs font-semibold text-white hover:bg-indigo-500"
        >
          + New Data Asset
        </Link>
      </div>

      {tab === "compute" ? (
        <ComputeStudio datasets={allPortfolioDatasets} initialAssetId={initialAssetId} />
      ) : items.length === 0 ? (
        <div className="rounded-2xl border border-dashed border-slate-300 bg-white/50 p-10 text-center text-sm text-slate-500 dark:border-slate-800 dark:bg-slate-900/40">
          No assets in this tab yet.
        </div>
      ) : (
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
          {items.map((asset) => (
            <AssetCard key={asset.id} asset={asset} />
          ))}
        </div>
      )}
    </div>
  );
}
