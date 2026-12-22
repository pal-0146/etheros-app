"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { ConnectButton } from "@rainbow-me/rainbowkit";
import { useQuery } from "@tanstack/react-query";
import { useAccount } from "wagmi";
import { useThemeMode } from "@/components/Providers";
import {
  NoWalletBanner,
  useWalletGuideModal,
  useWalletReadiness,
} from "@/components/WalletOnboarding";
import { api } from "@/lib/api";
import { useAuth } from "@/lib/auth";

const NAV_ITEMS = [
  { href: "/", label: "Explorer" },
  { href: "/share", label: "Share Data" },
  { href: "/vault", label: "My Vault" },
];

export function Header() {
  const pathname = usePathname();
  const { isConnected } = useAccount();
  const { isAuthenticated, isSigningIn, signIn, signOut } = useAuth();
  const { theme, toggleTheme } = useThemeMode();
  const readiness = useWalletReadiness();
  const { openGuide } = useWalletGuideModal();

  const health = useQuery({
    queryKey: ["health"],
    queryFn: api.health,
    refetchInterval: 15_000,
    retry: 1,
  });

  const apiUp = health.isSuccess && health.data.status === "ok";
  const chainUp = health.isSuccess && health.data.chain.ok;

  return (
    <>
      <NoWalletBanner />
      <header className="sticky top-0 z-30 border-b border-slate-200/80 bg-white/80 backdrop-blur-md dark:border-slate-800/80 dark:bg-slate-950/80">
        <div className="mx-auto flex max-w-6xl flex-wrap items-center justify-between gap-3 px-4 py-3.5">
          <div className="flex items-center gap-6">
            <Link href="/" className="flex items-center gap-2.5">
              <div className="flex h-9 w-9 items-center justify-center rounded-xl bg-gradient-to-br from-indigo-500 to-violet-600 font-bold text-white shadow-sm">
                E
              </div>
              <div>
                <span className="text-lg font-semibold tracking-tight">Etheros</span>
                <span className="ml-2 rounded-md bg-indigo-500/10 px-1.5 py-0.5 text-[10px] font-semibold uppercase tracking-wider text-indigo-600 dark:text-indigo-400">
                  v1.0
                </span>
              </div>
            </Link>

            <nav className="flex items-center gap-1">
              {NAV_ITEMS.map((item) => {
                const active =
                  item.href === "/" ? pathname === "/" : pathname.startsWith(item.href);
                return (
                  <Link
                    key={item.href}
                    href={item.href}
                    className={`rounded-xl px-3.5 py-1.5 text-sm font-medium transition ${
                      active
                        ? "bg-slate-900 text-white dark:bg-white dark:text-slate-950"
                        : "text-slate-600 hover:bg-slate-100 hover:text-slate-900 dark:text-slate-300 dark:hover:bg-slate-800/70 dark:hover:text-white"
                    }`}
                  >
                    {item.label}
                  </Link>
                );
              })}
            </nav>
          </div>

          <div className="flex items-center gap-2.5">
            <div
              title={
                health.isError
                  ? "FastAPI backend unreachable"
                  : `API: ${health.data?.ipfsProvider ?? "…"} | Chain: ${
                      chainUp ? "connected" : "offline"
                    }`
              }
              className="hidden items-center gap-1.5 rounded-full border border-slate-200 px-2.5 py-1 text-xs text-slate-600 sm:flex dark:border-slate-800 dark:text-slate-400"
            >
              <span
                className={`h-2 w-2 rounded-full ${
                  apiUp && chainUp
                    ? "bg-emerald-500"
                    : apiUp
                    ? "bg-amber-500"
                    : "bg-rose-500"
                }`}
              />
              <span>{apiUp ? `IPFS: ${health.data.ipfsProvider}` : "API offline"}</span>
            </div>

            <button
              type="button"
              onClick={openGuide}
              className="rounded-xl border border-slate-200 px-2.5 py-1.5 text-xs font-medium text-slate-600 hover:bg-slate-100 dark:border-slate-800 dark:text-slate-300 dark:hover:bg-slate-800"
            >
              {readiness.mounted && !readiness.hasWalletExtension
                ? "Install Wallet"
                : "Wallet Guide"}
            </button>

            {isConnected && (
              <button
                type="button"
                onClick={() => (isAuthenticated ? signOut() : void signIn().catch(() => {}))}
                disabled={isSigningIn}
                className={`rounded-xl border px-3 py-1.5 text-xs font-medium transition ${
                  isAuthenticated
                    ? "border-emerald-500/30 bg-emerald-500/10 text-emerald-700 hover:bg-emerald-500/20 dark:text-emerald-300"
                    : "border-indigo-500/40 bg-indigo-500/10 text-indigo-700 hover:bg-indigo-500/20 dark:text-indigo-300"
                }`}
              >
                {isSigningIn ? "Signing…" : isAuthenticated ? "SIWE Active" : "Sign In (SIWE)"}
              </button>
            )}

            <button
              type="button"
              onClick={toggleTheme}
              aria-label="Toggle theme"
              className="rounded-xl border border-slate-200 p-2 text-xs font-medium text-slate-600 hover:bg-slate-100 dark:border-slate-800 dark:text-slate-300 dark:hover:bg-slate-800"
            >
              {theme === "dark" ? "Light" : "Dark"}
            </button>

            {readiness.mounted && !readiness.hasWalletExtension && !isConnected ? (
              <button
                type="button"
                onClick={openGuide}
                className="rounded-xl bg-indigo-600 px-3.5 py-2 text-xs font-semibold text-white shadow-sm hover:bg-indigo-500"
              >
                Get a Wallet
              </button>
            ) : (
              <ConnectButton showBalance={false} accountStatus="address" chainStatus="icon" />
            )}
          </div>
        </div>
      </header>
    </>
  );
}
