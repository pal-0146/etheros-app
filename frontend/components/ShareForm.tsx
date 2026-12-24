"use client";

import { useRouter } from "next/navigation";
import { useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { parseEther } from "viem";
import { useAccount, useChainId, usePublicClient, useWriteContract } from "wagmi";
import { api, type UploadDto } from "@/lib/api";
import { useAuth } from "@/lib/auth";
import {
  useWalletGuideModal,
  useWalletReadiness,
  WalletSetupStepper,
} from "@/components/WalletOnboarding";
import {
  DELIVERY_MODE_TO_ENUM,
  etherosDataVaultAbi,
  formatBytes,
  getVaultAddress,
  VISIBILITY_TO_ENUM,
  type DeliveryModeName,
  type VisibilityName,
} from "@/lib/contract";

export function ShareForm() {
  const router = useRouter();
  const queryClient = useQueryClient();
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const { address, isConnected, chainId: walletChainId } = useAccount();
  const fallbackChainId = useChainId();
  const chainId = isConnected && walletChainId ? walletChainId : fallbackChainId;
  const publicClient = usePublicClient({ chainId });
  const { writeContractAsync } = useWriteContract();
  const { token, isAuthenticated, signIn } = useAuth();
  const readiness = useWalletReadiness();
  const { openGuide } = useWalletGuideModal();

  const vaultAddress = getVaultAddress(chainId);

  const [file, setFile] = useState<File | null>(null);
  const [title, setTitle] = useState("");
  const [description, setDescription] = useState("");
  const [visibility, setVisibility] = useState<VisibilityName>("public");
  const [deliveryMode, setDeliveryMode] = useState<DeliveryModeName>("downloadable");
  const [priceEth, setPriceEth] = useState("0.01");
  const [encrypt, setEncrypt] = useState(false);

  const [uploaded, setUploaded] = useState<UploadDto | null>(null);
  const [uploadNote, setUploadNote] = useState<string | null>(null);
  const [step, setStep] = useState<"idle" | "signing" | "uploading" | "publishing" | "done">("idle");
  const [error, setError] = useState<string | null>(null);

  function handleSelectFile(next: File | null) {
    setFile(next);
    setUploaded(null);
    setError(null);
    if (next && !title.trim()) {
      setTitle(next.name.replace(/\.[^.]+$/, ""));
    }
  }

  function handleVisibilityChange(next: VisibilityName) {
    setVisibility(next);
    setUploaded(null);
    setEncrypt(next !== "public");
  }

  async function handlePublish(e: React.FormEvent) {
    e.preventDefault();
    setError(null);

    if (!readiness.hasWalletExtension || !isConnected || !readiness.isSupportedChain) {
      openGuide();
      setError(
        !readiness.hasWalletExtension
          ? "Step 1 needed: install an Ethereum browser wallet (Rabby, MetaMask, Coinbase, Phantom, or Brave)."
          : !isConnected
          ? "Step 2 needed: connect your wallet before publishing."
          : "Step 3 needed: switch your wallet to Localhost 8545 or Sepolia."
      );
      return;
    }
    if (!vaultAddress) {
      openGuide();
      setError(
        `No EtherosDataVault deployment configured for chain ID ${chainId}. Run 'npm run contracts:deploy:local'.`
      );
      return;
    }
    if (!file) {
      setError("Choose a file to pin to IPFS.");
      return;
    }
    if (!title.trim()) {
      setError("Enter a title for this data asset.");
      return;
    }

    let priceWei = 0n;
    if (visibility === "paid") {
      try {
        priceWei = parseEther(priceEth.trim() || "0");
      } catch {
        setError("Enter a valid ETH price (for example 0.02).");
        return;
      }
      if (priceWei <= 0n) {
        setError("Paid assets require a price greater than 0 ETH.");
        return;
      }
    }

    try {
      let jwt = token;
      if (!isAuthenticated || !jwt) {
        setStep("signing");
        jwt = await signIn();
      }

      let ipfsResult = uploaded;
      if (!ipfsResult) {
        setStep("uploading");
        setUploadNote(null);
        ipfsResult = await api.uploadIpfs(file, encrypt, jwt, (note) => setUploadNote(note));
        setUploaded(ipfsResult);
        setUploadNote(null);
      }

      if (publicClient && address) {
        const balance = await publicClient.getBalance({ address }).catch(() => null);
        if (balance !== null && balance === 0n) {
          setStep("idle");
          setError(
            `Your file is pinned on IPFS (${ipfsResult.cid}), but wallet ${address.slice(
              0,
              6
            )}…${address.slice(-4)} has 0 ETH on chain ${chainId} for gas. Fund this wallet from a Sepolia faucet (or switch to your funded Sepolia wallet) and click Publish again.`
          );
          return;
        }
      }

      setStep("publishing");
      const hash = await writeContractAsync({
        address: vaultAddress,
        abi: etherosDataVaultAbi,
        functionName: "publishAsset",
        args: [
          {
            cid: ipfsResult.cid,
            contentHash: ipfsResult.contentHash,
            title: title.trim(),
            description: description.trim(),
            mimeType: ipfsResult.mimeType,
            fileSize: BigInt(ipfsResult.fileSize),
            visibility: VISIBILITY_TO_ENUM[visibility],
            deliveryMode: DELIVERY_MODE_TO_ENUM[deliveryMode],
            price: priceWei,
            encrypted: ipfsResult.encrypted,
          },
        ],
      });

      if (publicClient) {
        await publicClient.waitForTransactionReceipt({ hash });
      }
      await api.syncAssets().catch(() => {});
      await queryClient.invalidateQueries({ queryKey: ["assets"] });
      await queryClient.invalidateQueries({ queryKey: ["stats"] });
      await queryClient.invalidateQueries({ queryKey: ["vault"] });

      setStep("done");
      router.push("/vault");
    } catch (err) {
      setStep("idle");
      setError(err instanceof Error ? err.message : "Failed to publish asset");
    }
  }

  const busy = step !== "idle" && step !== "done";

  return (
    <div className="mx-auto max-w-2xl space-y-6">
      <WalletSetupStepper requireSiwe={true} compactWhenReady={true} />

      <form
        onSubmit={handlePublish}
        className="space-y-6 rounded-2xl border border-slate-200 bg-white p-6 shadow-sm dark:border-slate-800 dark:bg-slate-900/70"
      >
      <div>
        <h1 className="text-xl font-bold tracking-tight">Publish Data Asset</h1>
        <p className="mt-1 text-sm text-slate-600 dark:text-slate-400">
          Pin your file to IPFS, compute its SHA-256 integrity hash, and anchor access rules on{" "}
          <code>EtherosDataVault</code>.
        </p>
      </div>

      {!vaultAddress && (
        <div className="rounded-xl border border-amber-500/40 bg-amber-500/10 p-3.5 text-xs text-amber-800 dark:text-amber-300">
          Contract address not detected for chain <code>{chainId}</code>. Run{" "}
          <code>cd contracts && npm run deploy:local</code> to deploy and auto-sync{" "}
          <code>deployments.json</code>.
        </div>
      )}

      {/* Dropzone */}
      <div
        onDragOver={(e) => e.preventDefault()}
        onDrop={(e) => {
          e.preventDefault();
          const dropped = e.dataTransfer.files?.[0];
          if (dropped) handleSelectFile(dropped);
        }}
        onClick={() => fileInputRef.current?.click()}
        className="cursor-pointer rounded-2xl border-2 border-dashed border-slate-300 bg-slate-50/70 p-6 text-center transition hover:border-indigo-500 dark:border-slate-700 dark:bg-slate-950/40 dark:hover:border-indigo-400"
      >
        <input
          ref={fileInputRef}
          type="file"
          className="hidden"
          onChange={(e) => handleSelectFile(e.target.files?.[0] || null)}
        />
        {file ? (
          <div>
            <div className="text-sm font-semibold text-indigo-600 dark:text-indigo-400">
              {file.name}
            </div>
            <div className="mt-1 text-xs text-slate-500">
              {formatBytes(file.size)} • {file.type || "application/octet-stream"}
            </div>
          </div>
        ) : (
          <div>
            <div className="text-sm font-medium">Drop a file here, or click to browse</div>
            <div className="mt-1 text-xs text-slate-500">
              CSV, JSON, Parquet, PDF, images, archives (up to 100 MB)
            </div>
          </div>
        )}
      </div>

      {/* Metadata */}
      <div className="space-y-4">
        <label className="block">
          <span className="text-xs font-semibold uppercase tracking-wider text-slate-500">
            Title
          </span>
          <input
            type="text"
            required
            maxLength={200}
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            placeholder="e.g. Global Weather Station Telemetry (2026)"
            className="mt-1.5 w-full rounded-xl border border-slate-200 bg-transparent px-3.5 py-2 text-sm outline-none focus:border-indigo-500 dark:border-slate-700"
          />
        </label>

        <label className="block">
          <span className="text-xs font-semibold uppercase tracking-wider text-slate-500">
            Description
          </span>
          <textarea
            rows={3}
            maxLength={2000}
            value={description}
            onChange={(e) => setDescription(e.target.value)}
            placeholder="Schema notes, provenance, licensing, or usage details…"
            className="mt-1.5 w-full rounded-xl border border-slate-200 bg-transparent px-3.5 py-2 text-sm outline-none focus:border-indigo-500 dark:border-slate-700"
          />
        </label>
      </div>

      {/* Visibility */}
      <div>
        <span className="text-xs font-semibold uppercase tracking-wider text-slate-500">
          Access Mode
        </span>
        <div className="mt-2 grid gap-3 sm:grid-cols-3">
          {(
            [
              {
                id: "public",
                title: "Public",
                desc: "Free open download + on-chain SHA-256 verification.",
              },
              {
                id: "paid",
                title: "Paid",
                desc: "Multi-buyer ETH access purchase with pull withdrawals.",
              },
              {
                id: "private",
                title: "Private",
                desc: "Direct wallet-to-wallet allow-list with instant revocation.",
              },
            ] as const
          ).map((opt) => (
            <button
              key={opt.id}
              type="button"
              onClick={() => handleVisibilityChange(opt.id)}
              className={`rounded-xl border p-3.5 text-left transition ${
                visibility === opt.id
                  ? "border-indigo-500 bg-indigo-500/10 ring-1 ring-indigo-500"
                  : "border-slate-200 hover:bg-slate-50 dark:border-slate-800 dark:hover:bg-slate-800/50"
              }`}
            >
              <div className="text-sm font-semibold">{opt.title}</div>
              <div className="mt-1 text-xs text-slate-500 dark:text-slate-400">{opt.desc}</div>
            </button>
          ))}
        </div>
      </div>

      {visibility === "paid" && (
        <label className="block">
          <span className="text-xs font-semibold uppercase tracking-wider text-slate-500">
            Access Price (ETH)
          </span>
          <input
            type="text"
            inputMode="decimal"
            value={priceEth}
            onChange={(e) => setPriceEth(e.target.value)}
            className="mt-1.5 w-full rounded-xl border border-slate-200 bg-transparent px-3.5 py-2 text-sm outline-none focus:border-indigo-500 dark:border-slate-700"
          />
        </label>
      )}

      {/* Delivery Mode (Download vs Compute-to-Data) */}
      <div>
        <span className="text-xs font-semibold uppercase tracking-wider text-slate-500">
          Delivery Mode
        </span>
        <div className="mt-2 grid gap-3 sm:grid-cols-3">
          {(
            [
              {
                id: "downloadable",
                title: "Downloadable",
                desc: "Authorized wallets can download the verified raw file.",
              },
              {
                id: "compute_only",
                title: "Compute-Only",
                desc: "No raw download! Buyers run scripts on the data & get only verified results.",
              },
              {
                id: "both",
                title: "Download + Compute",
                desc: "Buyers can either download raw data or run distributed compute scripts.",
              },
            ] as const
          ).map((opt) => (
            <button
              key={opt.id}
              type="button"
              onClick={() => {
                setDeliveryMode(opt.id);
                if (opt.id === "compute_only") {
                  setEncrypt(true);
                  setUploaded(null);
                }
              }}
              className={`rounded-xl border p-3.5 text-left transition ${
                deliveryMode === opt.id
                  ? "border-cyan-500 bg-cyan-500/10 ring-1 ring-cyan-500"
                  : "border-slate-200 hover:bg-slate-50 dark:border-slate-800 dark:hover:bg-slate-800/50"
              }`}
            >
              <div className="text-sm font-semibold">{opt.title}</div>
              <div className="mt-1 text-xs text-slate-500 dark:text-slate-400">{opt.desc}</div>
            </button>
          ))}
        </div>
      </div>

      {/* Encryption Toggle */}
      <label className="flex items-start gap-3 rounded-xl border border-slate-200 p-3.5 dark:border-slate-800">
        <input
          type="checkbox"
          checked={encrypt}
          onChange={(e) => {
            setEncrypt(e.target.checked);
            setUploaded(null);
          }}
          className="mt-0.5 h-4 w-4 rounded border-slate-300 text-indigo-600"
        />
        <div className="text-xs">
          <div className="font-semibold text-slate-900 dark:text-slate-100">
            Encrypt payload with AES-256-GCM before pinning to IPFS
          </div>
          <div className="mt-0.5 text-slate-500 dark:text-slate-400">
            Recommended for Paid & Private assets so raw IPFS gateways only see ciphertext while
            authorized wallets receive verified plaintext.
          </div>
        </div>
      </label>

      {/* Pinned preview if step 1 completed */}
      {uploaded && (
        <div className="rounded-xl border border-emerald-500/30 bg-emerald-500/10 p-3.5 font-mono text-xs text-emerald-800 dark:text-emerald-300">
          <div>Pinned CID: {uploaded.cid}</div>
          <div className="mt-1">SHA-256: {uploaded.contentHash}</div>
        </div>
      )}

      {error && (
        <div className="rounded-xl border border-rose-500/30 bg-rose-500/10 p-3.5 text-xs text-rose-700 dark:text-rose-300">
          {error}
        </div>
      )}

      <button
        type="submit"
        disabled={busy || !file}
        className="w-full rounded-xl bg-indigo-600 px-4 py-2.5 text-sm font-semibold text-white shadow-sm transition hover:bg-indigo-500 disabled:opacity-50"
      >
        {step === "signing"
          ? "Step 1/3 — Waiting for SIWE wallet signature (0 Gas)…"
          : step === "uploading"
          ? `Step 2/3 — ${uploadNote || "Hashing & pinning to IPFS…"}`
          : step === "publishing"
          ? "Step 3/3 — Confirming Ethereum transaction in wallet…"
          : !readiness.hasWalletExtension
          ? "Install Wallet to Publish (Open Guide)"
          : !isConnected
          ? "Connect Wallet to Publish"
          : "Pin to IPFS & Anchor on Ethereum"}
      </button>
      </form>
    </div>
  );
}
