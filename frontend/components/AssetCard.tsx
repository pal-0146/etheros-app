import Link from "next/link";
import type { AssetDto } from "@/lib/api";
import { formatBytes, formatWei, shortAddr, shortHash } from "@/lib/contract";

const VISIBILITY_STYLES = {
  public:
    "border-emerald-500/30 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300",
  paid: "border-indigo-500/30 bg-indigo-500/10 text-indigo-700 dark:text-indigo-300",
  private:
    "border-amber-500/30 bg-amber-500/10 text-amber-700 dark:text-amber-300",
} as const;

export function AssetCard({ asset }: { asset: AssetDto }) {
  return (
    <Link
      href={`/assets/${asset.id}`}
      className="group flex flex-col justify-between rounded-2xl border border-slate-200/90 bg-white p-5 shadow-sm transition hover:-translate-y-0.5 hover:border-indigo-500/50 hover:shadow-md dark:border-slate-800 dark:bg-slate-900/70 dark:hover:border-indigo-400/50"
    >
      <div>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-1.5">
            <span
              className={`rounded-full border px-2.5 py-0.5 text-xs font-medium capitalize ${
                VISIBILITY_STYLES[asset.visibility]
              }`}
            >
              {asset.visibility}
            </span>
            {asset.deliveryMode === "compute_only" && (
              <span className="rounded-full border border-cyan-500/30 bg-cyan-500/10 px-2 py-0.5 text-[11px] font-medium text-cyan-700 dark:text-cyan-300">
                Compute-Only
              </span>
            )}
            {asset.deliveryMode === "both" && (
              <span className="rounded-full border border-violet-500/30 bg-violet-500/10 px-2 py-0.5 text-[11px] font-medium text-violet-700 dark:text-violet-300">
                Compute + DL
              </span>
            )}
            {asset.encrypted && (
              <span className="rounded-full border border-slate-300/70 bg-slate-100 px-2 py-0.5 text-[11px] font-medium text-slate-600 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-300">
                AES-256-GCM
              </span>
            )}
            {!asset.active && (
              <span className="rounded-full border border-rose-500/30 bg-rose-500/10 px-2 py-0.5 text-[11px] font-medium text-rose-600 dark:text-rose-400">
                Delisted
              </span>
            )}
          </div>
          <span className="font-mono text-xs text-slate-400">#{asset.id}</span>
        </div>

        <h3 className="mt-3 line-clamp-1 text-base font-semibold tracking-tight group-hover:text-indigo-600 dark:group-hover:text-indigo-400">
          {asset.title}
        </h3>
        <p className="mt-1 line-clamp-2 min-h-[2.5rem] text-sm text-slate-600 dark:text-slate-400">
          {asset.description || "On-chain verified IPFS data asset."}
        </p>

        <div className="mt-4 space-y-1.5 rounded-xl bg-slate-50 p-3 font-mono text-xs text-slate-600 dark:bg-slate-950/60 dark:text-slate-400">
          <div className="flex items-center justify-between">
            <span className="text-slate-400">CID</span>
            <span>{shortHash(asset.cid, 8, 6)}</span>
          </div>
          <div className="flex items-center justify-between">
            <span className="text-slate-400">SHA-256</span>
            <span>{shortHash(asset.contentHash, 8, 6)}</span>
          </div>
        </div>
      </div>

      <div className="mt-4 flex items-center justify-between border-t border-slate-100 pt-3.5 text-xs dark:border-slate-800">
        <div className="text-slate-500 dark:text-slate-400">
          <span>{formatBytes(asset.fileSize)}</span>
          <span className="mx-1.5">•</span>
          <span>{shortAddr(asset.owner)}</span>
        </div>

        <div className="font-semibold text-slate-900 dark:text-white">
          {asset.visibility === "paid"
            ? `${formatWei(asset.priceWei)} ETH`
            : asset.visibility === "public"
            ? "Free"
            : `${asset.accessCount} granted`}
        </div>
      </div>
    </Link>
  );
}
