"use client";

import React, { createContext, useCallback, useContext, useEffect, useMemo, useState } from "react";
import { useConnectModal } from "@rainbow-me/rainbowkit";
import { useAccount, useChainId, useSwitchChain } from "wagmi";
import { hardhat, sepolia } from "wagmi/chains";
import { useAuth } from "@/lib/auth";
import { getVaultAddress, shortAddr } from "@/lib/contract";

export interface WalletOption {
  name: string;
  tag: string;
  description: string;
  url: string;
  accent: string;
}

export const RECOMMENDED_WALLETS: WalletOption[] = [
  {
    name: "Rabby Wallet",
    tag: "Recommended for DeFi/Dev",
    description: "Open-source EVM extension with clear transaction simulation & smooth localhost switching.",
    url: "https://rabby.io/",
    accent: "border-indigo-500/30 bg-indigo-500/10 text-indigo-700 dark:text-indigo-300",
  },
  {
    name: "MetaMask",
    tag: "Most Popular",
    description: "Standard Ethereum browser extension for Chrome, Edge, Firefox, and Brave.",
    url: "https://metamask.io/download/",
    accent: "border-orange-500/30 bg-orange-500/10 text-orange-700 dark:text-orange-300",
  },
  {
    name: "Coinbase Wallet",
    tag: "Extension or Passkey",
    description: "Works as a Chrome extension or instant passkey Smart Wallet with no install required.",
    url: "https://www.coinbase.com/wallet/downloads",
    accent: "border-blue-500/30 bg-blue-500/10 text-blue-700 dark:text-blue-300",
  },
  {
    name: "Phantom / Brave / Rainbow",
    tag: "Multi-Wallet (EIP-6963)",
    description: "Any EIP-1193 or EIP-6963 EVM browser wallet is auto-detected by Etheros.",
    url: "https://rainbow.me/download",
    accent: "border-violet-500/30 bg-violet-500/10 text-violet-700 dark:text-violet-300",
  },
];

interface Eip6963AnnounceEvent extends Event {
  detail?: {
    info?: { name?: string; rdns?: string };
  };
}

interface EthereumWindow {
  ethereum?: {
    isMetaMask?: boolean;
    isRabby?: boolean;
    isCoinbaseWallet?: boolean;
    isBraveWallet?: boolean;
    isPhantom?: boolean;
    request?: (args: { method: string; params?: unknown[] }) => Promise<unknown>;
  };
}

export interface WalletReadiness {
  mounted: boolean;
  isLocalHost: boolean;
  hasWalletExtension: boolean;
  detectedWallets: string[];
  isConnected: boolean;
  address?: `0x${string}`;
  chainId: number;
  isSupportedChain: boolean;
  vaultAddress?: `0x${string}`;
  isAuthenticated: boolean;
  isSigningIn: boolean;
  currentStep: 1 | 2 | 3 | 4 | 5; // 5 = all steps complete
  openConnect: () => void;
  addOrSwitchLocalNetwork: () => Promise<void>;
  switchToSepolia: () => Promise<void>;
  signIn: () => Promise<string>;
  networkError: string | null;
}

export function useWalletReadiness(): WalletReadiness {
  const { address, isConnected, chainId: walletChainId } = useAccount();
  const fallbackChainId = useChainId();
  const chainId = isConnected && walletChainId ? walletChainId : fallbackChainId;
  const { switchChainAsync } = useSwitchChain();
  const { openConnectModal } = useConnectModal();
  const { isAuthenticated, isSigningIn, signIn } = useAuth();

  const [mounted, setMounted] = useState(false);
  const [isLocalHost, setIsLocalHost] = useState(true);
  const [hasInjected, setHasInjected] = useState(false);
  const [detectedWallets, setDetectedWallets] = useState<string[]>([]);
  const [networkError, setNetworkError] = useState<string | null>(null);

  useEffect(() => {
    setMounted(true);
    const host = window.location.hostname;
    setIsLocalHost(host === "localhost" || host === "127.0.0.1");
    const names = new Set<string>();
    const eth = (window as unknown as EthereumWindow).ethereum;
    if (eth) {
      setHasInjected(true);
      if (eth.isRabby) names.add("Rabby Wallet");
      else if (eth.isBraveWallet) names.add("Brave Wallet");
      else if (eth.isCoinbaseWallet) names.add("Coinbase Wallet");
      else if (eth.isPhantom) names.add("Phantom");
      else if (eth.isMetaMask) names.add("MetaMask");
      else names.add("Browser Wallet");
      setDetectedWallets(Array.from(names));
    }

    function onAnnounce(event: Event) {
      const e = event as Eip6963AnnounceEvent;
      const walletName = e.detail?.info?.name;
      setHasInjected(true);
      if (walletName) {
        names.add(walletName);
        setDetectedWallets(Array.from(names));
      }
    }

    window.addEventListener("eip6963:announceProvider", onAnnounce);
    window.dispatchEvent(new Event("eip6963:requestProvider"));
    return () => window.removeEventListener("eip6963:announceProvider", onAnnounce);
  }, []);

  const hasWalletExtension = hasInjected || isConnected;
  const isSupportedChain = isLocalHost
    ? chainId === hardhat.id || chainId === sepolia.id
    : chainId === sepolia.id;
  const vaultAddress = getVaultAddress(chainId);

  const currentStep: 1 | 2 | 3 | 4 | 5 = useMemo(() => {
    if (!hasWalletExtension) return 1;
    if (!isConnected) return 2;
    if (!isSupportedChain || !vaultAddress) return 3;
    if (!isAuthenticated) return 4;
    return 5;
  }, [hasWalletExtension, isAuthenticated, isConnected, isSupportedChain, vaultAddress]);

  const openConnect = useCallback(() => {
    if (openConnectModal) openConnectModal();
  }, [openConnectModal]);

  const addOrSwitchLocalNetwork = useCallback(async () => {
    setNetworkError(null);
    const localRpc = process.env.NEXT_PUBLIC_LOCAL_RPC_URL || "http://127.0.0.1:8545";
    try {
      await switchChainAsync({ chainId: hardhat.id });
    } catch {
      const eth = (window as unknown as EthereumWindow).ethereum;
      if (!eth?.request) {
        setNetworkError("Active wallet does not support automatic network addition.");
        return;
      }
      try {
        await eth.request({
          method: "wallet_addEthereumChain",
          params: [
            {
              chainId: "0x7a69", // 31337
              chainName: "Etheros Localhost (Hardhat)",
              nativeCurrency: { name: "Ether", symbol: "ETH", decimals: 18 },
              rpcUrls: [localRpc],
            },
          ],
        });
        await switchChainAsync({ chainId: hardhat.id });
      } catch (err) {
        setNetworkError(err instanceof Error ? err.message : "Could not add Hardhat network");
      }
    }
  }, [switchChainAsync]);

  const switchToSepolia = useCallback(async () => {
    setNetworkError(null);
    try {
      await switchChainAsync({ chainId: sepolia.id });
    } catch (err) {
      setNetworkError(err instanceof Error ? err.message : "Could not switch to Sepolia");
    }
  }, [switchChainAsync]);

  return {
    mounted,
    isLocalHost,
    hasWalletExtension,
    detectedWallets,
    isConnected,
    address,
    chainId,
    isSupportedChain,
    vaultAddress,
    isAuthenticated,
    isSigningIn,
    currentStep,
    openConnect,
    addOrSwitchLocalNetwork,
    switchToSepolia,
    signIn,
    networkError,
  };
}

/* -------------------------------------------------------------------------- */
/* Global Modal Context so any button or banner can pop open the guide        */
/* -------------------------------------------------------------------------- */

const GuideModalContext = createContext<{
  openGuide: () => void;
  closeGuide: () => void;
}>({
  openGuide: () => {},
  closeGuide: () => {},
});

export function useWalletGuideModal() {
  return useContext(GuideModalContext);
}

export function WalletGuideProvider({ children }: { children: React.ReactNode }) {
  const [open, setOpen] = useState(false);
  const value = useMemo(
    () => ({
      openGuide: () => setOpen(true),
      closeGuide: () => setOpen(false),
    }),
    []
  );

  return (
    <GuideModalContext.Provider value={value}>
      {children}
      {open && <WalletGuideModal onClose={() => setOpen(false)} />}
    </GuideModalContext.Provider>
  );
}

/* -------------------------------------------------------------------------- */
/* Top Dismissal Banner when no wallet extension is installed                 */
/* -------------------------------------------------------------------------- */

export function NoWalletBanner() {
  const readiness = useWalletReadiness();
  const { openGuide } = useWalletGuideModal();
  const [dismissed, setDismissed] = useState(false);

  if (!readiness.mounted || readiness.hasWalletExtension || dismissed) {
    return null;
  }

  return (
    <div className="border-b border-amber-500/30 bg-amber-500/10 px-4 py-2.5 text-xs text-amber-950 dark:text-amber-200">
      <div className="mx-auto flex max-w-6xl flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <span className="rounded-md bg-amber-500/20 px-2 py-0.5 font-semibold">
            No Web3 Wallet Detected
          </span>
          <span>
            You can browse & download public IPFS files freely. To publish, buy, or decrypt private
            assets, install any EVM wallet (Rabby, MetaMask, Coinbase, Phantom, or Brave).
          </span>
        </div>
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={openGuide}
            className="rounded-lg bg-amber-600 px-3 py-1 font-semibold text-white hover:bg-amber-500"
          >
            Step-by-Step Setup
          </button>
          <button
            type="button"
            onClick={() => setDismissed(true)}
            aria-label="Dismiss wallet notice"
            className="px-1.5 py-1 opacity-70 hover:opacity-100"
          >
            ✕
          </button>
        </div>
      </div>
    </div>
  );
}

/* -------------------------------------------------------------------------- */
/* Reusable 4-Step Interactive Onboarding & Readiness Checklist               */
/* -------------------------------------------------------------------------- */

export function WalletSetupStepper({
  requireSiwe = true,
  compactWhenReady = false,
}: {
  requireSiwe?: boolean;
  compactWhenReady?: boolean;
}) {
  const r = useWalletReadiness();
  const [showLocalTip, setShowLocalTip] = useState(false);
  const [siweErr, setSiweErr] = useState<string | null>(null);

  if (!r.mounted) return null;

  const allReady = requireSiwe ? r.currentStep === 5 : r.currentStep >= 4;

  if (allReady && compactWhenReady) {
    return (
      <div className="flex flex-wrap items-center justify-between gap-2 rounded-2xl border border-emerald-500/30 bg-emerald-500/10 px-4 py-3 text-xs text-emerald-800 dark:text-emerald-300">
        <div className="flex items-center gap-2 font-medium">
          <span className="flex h-5 w-5 items-center justify-center rounded-full bg-emerald-500 text-[11px] font-bold text-white">
            ✓
          </span>
          <span>
            Wallet ready ({shortAddr(r.address)}) •{" "}
            {r.chainId === hardhat.id ? "Hardhat Localhost (31337)" : "Sepolia (11155111)"}
            {r.isAuthenticated ? " • SIWE Authenticated" : ""}
          </span>
        </div>
        <span className="font-mono text-[11px] opacity-80">
          Vault: {shortAddr(r.vaultAddress)}
        </span>
      </div>
    );
  }

  const step1Done = r.hasWalletExtension;
  const step2Done = r.isConnected;
  const step3Done = r.isConnected && r.isSupportedChain && Boolean(r.vaultAddress);
  const step4Done = step3Done && r.isAuthenticated;

  return (
    <div className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm dark:border-slate-800 dark:bg-slate-900/80">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h2 className="text-base font-bold tracking-tight">
            Quick Wallet Setup ({allReady ? "Complete" : `Step ${Math.min(r.currentStep, requireSiwe ? 4 : 3)} of ${requireSiwe ? 4 : 3}`})
          </h2>
          <p className="mt-0.5 text-xs text-slate-500 dark:text-slate-400">
            Etheros works with <strong>any</strong> Ethereum browser wallet — MetaMask is optional.
          </p>
        </div>
        {r.detectedWallets.length > 0 && (
          <span className="rounded-full border border-emerald-500/30 bg-emerald-500/10 px-2.5 py-0.5 text-[11px] font-medium text-emerald-700 dark:text-emerald-300">
            Detected: {r.detectedWallets.join(", ")}
          </span>
        )}
      </div>

      <ol className="mt-4 space-y-3">
        {/* STEP 1: INSTALL */}
        <StepRow
          number={1}
          done={step1Done}
          active={r.currentStep === 1}
          title="Install an Ethereum Browser Wallet"
          summary={
            step1Done
              ? `Browser wallet detected${r.detectedWallets.length ? ` (${r.detectedWallets.join(", ")})` : ""}.`
              : "No wallet extension found in this browser yet."
          }
        >
          <p className="text-xs text-slate-600 dark:text-slate-300">
            Pick <strong>any one</strong> of these compatible EVM wallets, install the browser
            extension (or use Coinbase Passkey), then click refresh:
          </p>
          <div className="mt-3 grid gap-2.5 sm:grid-cols-2">
            {RECOMMENDED_WALLETS.map((w) => (
              <a
                key={w.name}
                href={w.url}
                target="_blank"
                rel="noreferrer"
                className="group flex flex-col justify-between rounded-xl border border-slate-200 p-3 transition hover:border-indigo-500 dark:border-slate-700 dark:hover:border-indigo-400"
              >
                <div>
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-xs font-bold group-hover:text-indigo-600 dark:group-hover:text-indigo-400">
                      {w.name} ↗
                    </span>
                    <span className={`rounded-full border px-2 py-0.5 text-[10px] font-medium ${w.accent}`}>
                      {w.tag}
                    </span>
                  </div>
                  <p className="mt-1 text-[11px] text-slate-500 dark:text-slate-400">
                    {w.description}
                  </p>
                </div>
              </a>
            ))}
          </div>
          <div className="mt-3 flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => window.location.reload()}
              className="rounded-xl bg-indigo-600 px-3.5 py-1.5 text-xs font-semibold text-white hover:bg-indigo-500"
            >
              I Installed a Wallet — Refresh & Detect
            </button>
            <button
              type="button"
              onClick={r.openConnect}
              className="rounded-xl border border-slate-200 px-3 py-1.5 text-xs font-medium hover:bg-slate-50 dark:border-slate-700 dark:hover:bg-slate-800"
            >
              Or Use Coinbase Passkey Wallet
            </button>
          </div>
        </StepRow>

        {/* STEP 2: CONNECT */}
        <StepRow
          number={2}
          done={step2Done}
          active={r.currentStep === 2}
          title="Connect Your Wallet to Etheros"
          summary={
            step2Done
              ? `Connected as ${shortAddr(r.address)}.`
              : "Authorize Etheros to view your public wallet address."
          }
        >
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={r.openConnect}
              className="rounded-xl bg-indigo-600 px-4 py-2 text-xs font-semibold text-white shadow-sm hover:bg-indigo-500"
            >
              Connect Wallet
            </button>
            <span className="text-xs text-slate-500 dark:text-slate-400">
              Approve the connection prompt in your wallet extension.
            </span>
          </div>
        </StepRow>

        {/* STEP 3: NETWORK & CONTRACT */}
        <StepRow
          number={3}
          done={step3Done}
          active={r.currentStep === 3}
          title={
            r.isLocalHost
              ? "Select Network (Localhost 8545 or Sepolia)"
              : "Switch Wallet to Ethereum Sepolia Testnet"
          }
          summary={
            step3Done
              ? `Connected to ${r.chainId === hardhat.id ? "Hardhat Localhost (31337)" : "Sepolia (11155111)"} • Vault ${shortAddr(r.vaultAddress)}.`
              : !r.isSupportedChain
              ? r.isLocalHost
                ? `Wallet is on chain ID ${r.chainId}. Switch to Localhost 8545 or Sepolia.`
                : `Wallet is on chain ID ${r.chainId}. Switch to Ethereum Sepolia Testnet (11155111).`
              : `No EtherosDataVault deployment configured yet for chain ${r.chainId}.`
          }
        >
          <div className="space-y-2.5 text-xs">
            <div className="flex flex-wrap gap-2">
              {r.isLocalHost ? (
                <>
                  <button
                    type="button"
                    onClick={() => void r.addOrSwitchLocalNetwork()}
                    className="rounded-xl bg-indigo-600 px-3.5 py-1.5 font-semibold text-white hover:bg-indigo-500"
                  >
                    1-Click Add / Switch to Localhost 8545
                  </button>
                  <button
                    type="button"
                    onClick={() => void r.switchToSepolia()}
                    className="rounded-xl border border-slate-200 px-3.5 py-1.5 font-medium hover:bg-slate-50 dark:border-slate-700 dark:hover:bg-slate-800"
                  >
                    Switch to Sepolia Testnet
                  </button>
                </>
              ) : (
                <button
                  type="button"
                  onClick={() => void r.switchToSepolia()}
                  className="rounded-xl bg-indigo-600 px-3.5 py-1.5 font-semibold text-white hover:bg-indigo-500"
                >
                  1-Click Switch to Sepolia Testnet
                </button>
              )}
              <button
                type="button"
                onClick={() => setShowLocalTip((v) => !v)}
                className="rounded-xl px-2.5 py-1.5 font-medium text-indigo-600 hover:underline dark:text-indigo-400"
              >
                {showLocalTip ? "Hide test ETH tip" : "Need free test ETH?"}
              </button>
            </div>

            {!r.vaultAddress && r.isSupportedChain && (
              <div className="rounded-xl border border-amber-500/30 bg-amber-500/10 p-2.5 text-amber-800 dark:text-amber-300">
                {r.isLocalHost ? (
                  <>
                    Deploy the contract locally by running{" "}
                    <code>npm run contracts:deploy:local</code> in your project root.
                  </>
                ) : (
                  <>
                    Contract address not configured yet — deploy to Sepolia and set{" "}
                    <code>NEXT_PUBLIC_VAULT_ADDRESS</code> on Vercel.
                  </>
                )}
              </div>
            )}

            {showLocalTip && (
              <div className="rounded-xl border border-slate-200 bg-slate-50 p-3 text-slate-600 dark:border-slate-800 dark:bg-slate-950/60 dark:text-slate-300">
                {r.isLocalHost ? (
                  <>
                    <div className="font-semibold">
                      Importing a funded local test account (10,000 ETH):
                    </div>
                    <ol className="mt-1 list-inside list-decimal space-y-1">
                      <li>
                        Look at the terminal running <code>npm run contracts:node</code> — Hardhat
                        prints 20 test accounts and private keys.
                      </li>
                      <li>
                        In your wallet extension, choose{" "}
                        <strong>Add Account → Import Private Key</strong> and paste Account #1&apos;s
                        key (local dev only — never use test keys on Mainnet!).
                      </li>
                    </ol>
                  </>
                ) : (
                  <>
                    <div className="font-semibold">Getting free Sepolia Testnet ETH:</div>
                    <p className="mt-1">
                      Request free test ETH for your wallet address from the{" "}
                      <a
                        href="https://cloud.google.com/application/web3/faucet/ethereum/sepolia"
                        target="_blank"
                        rel="noreferrer"
                        className="font-medium text-indigo-600 underline dark:text-indigo-400"
                      >
                        Google Cloud Sepolia Faucet ↗
                      </a>{" "}
                      or{" "}
                      <a
                        href="https://www.alchemy.com/faucets/ethereum-sepolia"
                        target="_blank"
                        rel="noreferrer"
                        className="font-medium text-indigo-600 underline dark:text-indigo-400"
                      >
                        Alchemy Sepolia Faucet ↗
                      </a>
                      .
                    </p>
                  </>
                )}
              </div>
            )}

            {r.networkError && (
              <div className="text-rose-600 dark:text-rose-400">{r.networkError}</div>
            )}
          </div>
        </StepRow>

        {/* STEP 4: SIWE */}
        {requireSiwe && (
          <StepRow
            number={4}
            done={step4Done}
            active={r.currentStep === 4}
            title="Sign In with Ethereum (Free, 0 Gas)"
            summary={
              step4Done
                ? "SIWE session active — ready to upload, encrypt, and verify IPFS files."
                : "Sign a one-time off-chain message to authenticate with the IPFS & encryption API."
            }
          >
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                disabled={r.isSigningIn}
                onClick={() => {
                  setSiweErr(null);
                  void r.signIn().catch((e) =>
                    setSiweErr(e instanceof Error ? e.message : "Signature cancelled")
                  );
                }}
                className="rounded-xl bg-indigo-600 px-4 py-1.5 text-xs font-semibold text-white hover:bg-indigo-500 disabled:opacity-50"
              >
                {r.isSigningIn ? "Check wallet to sign…" : "Sign Message (0 Gas)"}
              </button>
              {siweErr && <span className="text-xs text-rose-600 dark:text-rose-400">{siweErr}</span>}
            </div>
          </StepRow>
        )}
      </ol>
    </div>
  );
}

function StepRow({
  number,
  done,
  active,
  title,
  summary,
  children,
}: {
  number: number;
  done: boolean;
  active: boolean;
  title: string;
  summary: string;
  children?: React.ReactNode;
}) {
  return (
    <li
      className={`rounded-xl border p-3.5 transition ${
        active
          ? "border-indigo-500/60 bg-indigo-500/5 ring-1 ring-indigo-500/30"
          : done
          ? "border-emerald-500/25 bg-emerald-500/[0.04]"
          : "border-slate-200/80 opacity-75 dark:border-slate-800"
      }`}
    >
      <div className="flex items-start gap-3">
        <span
          className={`mt-0.5 flex h-6 w-6 shrink-0 items-center justify-center rounded-full text-xs font-bold ${
            done
              ? "bg-emerald-500 text-white"
              : active
              ? "bg-indigo-600 text-white"
              : "bg-slate-200 text-slate-600 dark:bg-slate-800 dark:text-slate-400"
          }`}
        >
          {done ? "✓" : number}
        </span>
        <div className="min-w-0 flex-1">
          <div className="text-sm font-semibold">{title}</div>
          <div className="mt-0.5 text-xs text-slate-500 dark:text-slate-400">{summary}</div>
          {active && children && <div className="mt-3">{children}</div>}
        </div>
      </div>
    </li>
  );
}

/* -------------------------------------------------------------------------- */
/* Modal wrapper so users can open the step-by-step guide from anywhere       */
/* -------------------------------------------------------------------------- */

export function WalletGuideModal({ onClose }: { onClose: () => void }) {
  return (
    <div
      role="dialog"
      aria-modal="true"
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 p-4 backdrop-blur-sm"
      onClick={onClose}
    >
      <div
        className="max-h-[90vh] w-full max-w-2xl overflow-y-auto rounded-2xl bg-slate-50 p-4 shadow-xl dark:bg-slate-950"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="mb-3 flex items-center justify-between px-1">
          <span className="text-xs font-semibold uppercase tracking-wider text-indigo-600 dark:text-indigo-400">
            Etheros Wallet Onboarding
          </span>
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg px-2.5 py-1 text-xs font-medium text-slate-500 hover:bg-slate-200 dark:hover:bg-slate-800"
          >
            Close ✕
          </button>
        </div>
        <WalletSetupStepper requireSiwe={true} compactWhenReady={false} />
      </div>
    </div>
  );
}
