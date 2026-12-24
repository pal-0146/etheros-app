import { formatEther } from "viem";
import deploymentsJson from "@/lib/generated/deployments.json";
import { etherosDataVaultAbi } from "@/lib/generated/etherosDataVaultAbi";

export { etherosDataVaultAbi };

export type VisibilityName = "public" | "paid" | "private";
export type DeliveryModeName = "downloadable" | "compute_only" | "both";

export const VISIBILITY_TO_ENUM: Record<VisibilityName, number> = {
  public: 0,
  paid: 1,
  private: 2,
};

export const DELIVERY_MODE_TO_ENUM: Record<DeliveryModeName, number> = {
  downloadable: 0,
  compute_only: 1,
  both: 2,
};

type DeploymentEntry = {
  network: string;
  address: string;
  blockNumber: number;
};

const deployments = deploymentsJson as Record<string, DeploymentEntry | undefined>;

export function getVaultAddress(chainId?: number): `0x${string}` | undefined {
  const envOverride = process.env.NEXT_PUBLIC_VAULT_ADDRESS?.trim();
  if (envOverride && /^0x[0-9a-fA-F]{40}$/.test(envOverride)) {
    return envOverride as `0x${string}`;
  }
  if (!chainId) return undefined;
  const recorded = deployments[String(chainId)]?.address;
  if (recorded && /^0x[0-9a-fA-F]{40}$/.test(recorded)) {
    return recorded as `0x${string}`;
  }
  return undefined;
}

export function shortAddr(addr?: string | null, chars = 4): string {
  if (!addr) return "";
  if (addr.length <= chars * 2 + 2) return addr;
  return `${addr.slice(0, chars + 2)}…${addr.slice(-chars)}`;
}

export function shortHash(value?: string | null, head = 10, tail = 6): string {
  if (!value) return "";
  if (value.length <= head + tail + 2) return value;
  return `${value.slice(0, head)}…${value.slice(-tail)}`;
}

export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return "0 B";
  const units = ["B", "KB", "MB", "GB"];
  const idx = Math.min(Math.floor(Math.log(bytes) / Math.log(1024)), units.length - 1);
  const val = bytes / Math.pow(1024, idx);
  return `${val >= 10 || idx === 0 ? val.toFixed(0) : val.toFixed(1)} ${units[idx]}`;
}

export function formatWei(wei?: string | bigint | null): string {
  if (!wei) return "0";
  try {
    const raw = formatEther(typeof wei === "bigint" ? wei : BigInt(wei));
    const num = Number(raw);
    if (num === 0) return "0";
    if (num < 0.0001) return "<0.0001";
    return num.toFixed(4).replace(/\.?0+$/, "");
  } catch {
    return "0";
  }
}

export function buildSiweMessage(params: {
  domain: string;
  address: string;
  uri: string;
  chainId: number;
  nonce: string;
}): string {
  const issuedAt = new Date().toISOString();
  return [
    `${params.domain} wants you to sign in with your Ethereum account:`,
    params.address,
    "",
    "Sign in to Etheros Data Vault to upload, verify, and decrypt authorized IPFS assets.",
    "",
    `URI: ${params.uri}`,
    "Version: 1",
    `Chain ID: ${params.chainId}`,
    `Nonce: ${params.nonce}`,
    `Issued At: ${issuedAt}`,
  ].join("\n");
}
