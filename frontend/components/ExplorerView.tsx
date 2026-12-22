"use client";

import Link from "next/link";
import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { AssetCard } from "@/components/AssetCard";
import { api, getApiBase } from "@/lib/api";
import { formatWei, shortAddr, type VisibilityName } from "@/lib/contract";

const FILTERS: { label: string; value: VisibilityName | "" }[] = [
  { label: "All Assets", value: "" },
  { label: "Public", value: "public" },
  { label: "Paid", value: "paid" },
  { label: "Private", value: "private" },
];

export function ExplorerView() {
  const [search, setSearch] = useState("");
  const [visibility, setVisibility] = useState<VisibilityName | "">("");
  const [sort, setSort] = useState("newest");

  const stats = useQuery({
    queryKey: ["stats"],
    queryFn: api.stats,
    refetchInterval: 10_000,
  });

  const assets = useQuery({
    queryKey: ["assets", search, visibility, sort],
    queryFn: () => api.listAssets({ q: search.trim() || undefined, visibility, sort, limit: 36 }),
    refetchInterval: 8_000,
  });

  const activity = useQuery({
    queryKey: ["activity", "global"],
    queryFn: () => api.listActivity({ limit: 8 }),
    refetchInterval: 10_000,
  });

  return (
    <div className="space-y-8">
      {/* Hero Banner */}
      <section className="relative overflow-hidden rounded-2xl border border-slate-200 bg-gradient-to-br from-indigo-600 via-indigo-700 to-slate-900 p-7 text-white shadow-sm dark:border-slate-800">
        <div className="max-w-2xl">
          <span className="inline-flex items-center rounded-full bg-white/15 px-3 py-1 text-xs font-medium backdrop-blur">
            Ethereum + IPFS Verifiable Data Vault
          </span>
          <h1 className="mt-3 text-2xl font-bold tracking-tight sm:text-3xl">
            Share, monetize, and verify datasets without centralized gatekeepers.
          </h1>
          <p className="mt-2 text-sm text-indigo-100/90">
            Every asset anchors an immutable IPFS CIDv1 and SHA-256 content hash on Ethereum,
            with AES-256-GCM envelope encryption for paid and wallet-gated files.
          </p>
          <div className="mt-5 flex flex-wrap gap-3">
            <Link
              href="/share"
              className="rounded-xl bg-white px-4 py-2 text-sm font-semibold text-slate-900 shadow-sm transition hover:bg-indigo-50"
            >
              Publish Data Asset
            </Link>
            <Link
              href="/vault"
              className="rounded-xl border border-white/30 bg-white/10 px-4 py-2 text-sm font-medium text-white backdrop-blur transition hover:bg-white/20"
            >
              Open My Vault
            </Link>
          </div>
        </div>

        {/* Metrics */}
        <div className="mt-7 grid grid-cols-2 gap-3 sm:grid-cols-5">
          {[
            { label: "Active Assets", value: stats.data?.activeAssets ?? "—" },
            { label: "Public", value: stats.data?.publicAssets ?? "—" },
            { label: "Paid", value: stats.data?.paidAssets ?? "—" },
            { label: "Private", value: stats.data?.privateAssets ?? "—" },
            { label: "Publishers", value: stats.data?.uniqueOwners ?? "—" },
          ].map((m) => (
            <div
              key={m.label}
              className="rounded-xl border border-white/15 bg-white/10 px-3.5 py-2.5 backdrop-blur-sm"
            >
              <div className="text-xs text-indigo-100/80">{m.label}</div>
              <div className="mt-0.5 text-lg font-bold">{m.value}</div>
            </div>
          ))}
        </div>
      </section>

      {/* Search & Filters */}
      <section className="flex flex-col justify-between gap-3 sm:flex-row sm:items-center">
        <div className="flex flex-wrap items-center gap-1.5">
          {FILTERS.map((f) => (
            <button
              key={f.label}
              type="button"
              onClick={() => setVisibility(f.value)}
              className={`rounded-xl px-3.5 py-1.5 text-sm font-medium transition ${
                visibility === f.value
                  ? "bg-indigo-600 text-white shadow-sm"
                  : "border border-slate-200 bg-white text-slate-600 hover:bg-slate-100 dark:border-slate-800 dark:bg-slate-900 dark:text-slate-300 dark:hover:bg-slate-800"
              }`}
            >
              {f.label}
            </button>
          ))}
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          <input
            type="search"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search title, CID, MIME…"
            className="w-full rounded-xl border border-slate-200 bg-white px-3.5 py-1.5 text-sm outline-none focus:border-indigo-500 sm:w-64 dark:border-slate-800 dark:bg-slate-900"
          />
          <select
            value={sort}
            onChange={(e) => setSort(e.target.value)}
            aria-label="Sort assets"
            className="rounded-xl border border-slate-200 bg-white px-3 py-1.5 text-sm outline-none focus:border-indigo-500 dark:border-slate-800 dark:bg-slate-900"
          >
            <option value="newest">Newest first</option>
            <option value="popular">Most accessed</option>
            <option value="price_asc">Price: Low → High</option>
            <option value="price_desc">Price: High → Low</option>
            <option value="oldest">Oldest first</option>
          </select>
        </div>
      </section>

      {/* Catalog Grid */}
      <section>
        {assets.isError && (
          <div className="rounded-2xl border border-rose-500/30 bg-rose-500/10 p-5 text-sm text-rose-700 dark:text-rose-300">
            Could not reach the Etheros API at <code>{getApiBase()}</code>.{" "}
            {getApiBase().includes("localhost") || getApiBase().includes("127.0.0.1")
              ? "Make sure the FastAPI backend is running locally on port 8000."
              : "Verify that the backend service is online and CORS_ORIGINS allows this domain."}
          </div>
        )}

        {assets.isLoading && (
          <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
            {[1, 2, 3].map((n) => (
              <div
                key={n}
                className="h-56 animate-pulse rounded-2xl border border-slate-200 bg-white dark:border-slate-800 dark:bg-slate-900"
              />
            ))}
          </div>
        )}

        {assets.isSuccess && assets.data.items.length === 0 && (
          <div className="rounded-2xl border border-dashed border-slate-300 bg-white/60 p-10 text-center dark:border-slate-800 dark:bg-slate-900/40">
            <h3 className="text-base font-semibold">No matching data assets</h3>
            <p className="mt-1 text-sm text-slate-500 dark:text-slate-400">
              Pin your first file to IPFS and anchor its SHA-256 proof on Ethereum.
            </p>
            <Link
              href="/share"
              className="mt-4 inline-block rounded-xl bg-indigo-600 px-4 py-2 text-sm font-medium text-white hover:bg-indigo-500"
            >
              Share First Asset
            </Link>
          </div>
        )}

        {assets.isSuccess && assets.data.items.length > 0 && (
          <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
            {assets.data.items.map((asset) => (
              <AssetCard key={asset.id} asset={asset} />
            ))}
          </div>
        )}
      </section>

      {/* Live On-Chain Audit Stream */}
      {activity.data && activity.data.length > 0 && (
        <section className="rounded-2xl border border-slate-200 bg-white p-5 dark:border-slate-800 dark:bg-slate-900/70">
          <h2 className="text-sm font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400">
            Recent On-Chain Activity
          </h2>
          <div className="mt-3 divide-y divide-slate-100 dark:divide-slate-800">
            {activity.data.map((ev) => (
              <div key={ev.id} className="flex flex-wrap items-center justify-between gap-2 py-2.5 text-xs">
                <div className="flex items-center gap-2">
                  <span className="rounded-md bg-slate-100 px-2 py-0.5 font-mono font-medium dark:bg-slate-800">
                    {ev.eventType}
                  </span>
                  {ev.assetId && (
                    <Link
                      href={`/assets/${ev.assetId}`}
                      className="font-medium text-indigo-600 hover:underline dark:text-indigo-400"
                    >
                      Asset #{ev.assetId}
                    </Link>
                  )}
                  {ev.actor && <span className="text-slate-500">by {shortAddr(ev.actor)}</span>}
                  {ev.counterparty && (
                    <span className="text-slate-500">→ {shortAddr(ev.counterparty)}</span>
                  )}
                </div>
                <div className="flex items-center gap-3 font-mono text-slate-400">
                  {ev.amountWei && ev.amountWei !== "0" && (
                    <span className="text-slate-600 dark:text-slate-300">
                      {formatWei(ev.amountWei)} ETH
                    </span>
                  )}
                  <span>Block #{ev.blockNumber}</span>
                </div>
              </div>
            ))}
          </div>
        </section>
      )}
    </div>
  );
}
