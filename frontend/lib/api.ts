import type { DeliveryModeName, VisibilityName } from "@/lib/contract";

export function getApiBase(): string {
  const configured = process.env.NEXT_PUBLIC_API_URL?.trim();
  if (configured) return configured.replace(/\/$/, "");
  if (typeof window !== "undefined") {
    const host = window.location.hostname;
    if (host === "etheros.spal0146.com" || host.endsWith(".spal0146.com")) {
      return "https://etheros-api.spal0146.com";
    }
  }
  return "http://localhost:8000";
}

export const API_BASE = getApiBase();

export type AccessKind = "owner" | "purchased" | "granted" | "public" | "none";

export interface AssetDto {
  id: number;
  owner: `0x${string}`;
  cid: string;
  contentHash: `0x${string}`;
  title: string;
  description: string;
  mimeType: string;
  fileSize: number;
  visibility: VisibilityName;
  deliveryMode: DeliveryModeName;
  priceWei: string;
  encrypted: boolean;
  active: boolean;
  accessCount: number;
  filename: string | null;
  createdAt: string;
  updatedAt: string;
  gatewayUrl: string | null;
}

export interface AssetPageDto {
  items: AssetDto[];
  total: number;
  limit: number;
  offset: number;
}

export interface UploadDto {
  cid: string;
  contentHash: `0x${string}`;
  fileSize: number;
  storedSize: number;
  mimeType: string;
  filename: string;
  encrypted: boolean;
  provider: string;
  gatewayUrl: string | null;
}

export interface AccessDto {
  assetId: number;
  account: string;
  hasAccess: boolean;
  kind: AccessKind;
}

export interface GrantDto {
  account: `0x${string}`;
  kind: "granted" | "purchased";
  updatedAt: string;
}

export interface VerifyDto {
  assetId: number;
  cid: string;
  expectedHash: string;
  actualHash: string | null;
  verified: boolean;
  encrypted: boolean;
  detail: string | null;
}

export interface VaultDto {
  address: `0x${string}`;
  owned: AssetDto[];
  shared: AssetDto[];
  purchased: AssetDto[];
  pendingWithdrawalsWei: string;
}

export interface ActivityDto {
  id: number;
  eventType: string;
  assetId: number | null;
  actor: string | null;
  counterparty: string | null;
  amountWei: string | null;
  blockNumber: number;
  txHash: string;
  occurredAt: string;
}

export interface StatsDto {
  totalAssets: number;
  activeAssets: number;
  publicAssets: number;
  paidAssets: number;
  privateAssets: number;
  uniqueOwners: number;
  totalEvents: number;
}

export interface HealthDto {
  status: "ok" | "degraded";
  version: string;
  environment: string;
  database: { ok: boolean; detail: string | null };
  ipfs: { ok: boolean; detail: string | null };
  ipfsProvider: string;
  chain: {
    ok: boolean;
    chainId: number;
    vaultAddress: string | null;
    latestBlock: number | null;
    indexedBlock: number | null;
    indexerError: string | null;
  };
}

export interface ComputeInfoDto {
  ok: boolean;
  provider: string;
  nodes: string[];
  timeoutSeconds: number;
  maxOutputMb: number;
}

export interface ScriptDto {
  id: number;
  owner: string;
  name: string;
  description: string;
  language: string;
  filename: string;
  cid: string;
  contentHash: string;
  codePreview: string;
  fileSize: number;
  createdAt: string;
}

export interface JobDto {
  id: number;
  assetId: number;
  assetTitle: string | null;
  scriptId: number;
  scriptName: string | null;
  runner: string;
  provider: string;
  workerNode: string;
  status: string;
  exitCode: number | null;
  stdout: string;
  stderr: string;
  gatekeeperPassed: boolean;
  gatekeeperDetail: string;
  resultCid: string | null;
  resultHash: string | null;
  resultFilename: string | null;
  resultMime: string | null;
  resultSize: number | null;
  durationMs: number;
  createdAt: string;
  completedAt: string | null;
}

export class ApiError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

async function request<T>(path: string, init: RequestInit = {}, token?: string | null): Promise<T> {
  const headers = new Headers(init.headers);
  if (token) headers.set("Authorization", `Bearer ${token}`);
  if (init.body && !(init.body instanceof FormData) && !headers.has("Content-Type")) {
    headers.set("Content-Type", "application/json");
  }

  const res = await fetch(`${getApiBase()}${path}`, { ...init, headers });
  if (!res.ok) {
    let detail = `HTTP ${res.status}`;
    try {
      const data = await res.json();
      detail = typeof data.detail === "string" ? data.detail : JSON.stringify(data.detail || data);
    } catch {
      // ignore non-json error bodies
    }
    throw new ApiError(res.status, detail);
  }
  return (await res.json()) as T;
}

const CHUNK_BYTES = 2_500_000; // 2.5 MB slices stay safely under Vercel's 4.5 MB body cap

export const api = {
  health: () => request<HealthDto>("/api/health"),
  stats: () => request<StatsDto>("/api/stats"),
  nonce: () => request<{ nonce: string; expiresIn: number }>("/api/auth/nonce"),
  verifySiwe: (message: string, signature: string) =>
    request<{ accessToken: string; address: string; expiresAt: string }>("/api/auth/verify", {
      method: "POST",
      body: JSON.stringify({ message, signature }),
    }),
  me: (token: string) => request<{ address: string }>("/api/auth/me", {}, token),

  uploadIpfs: async (
    file: File,
    encrypt: boolean,
    token: string,
    onProgress?: (label: string) => void
  ): Promise<UploadDto> => {
    if (file.size <= CHUNK_BYTES) {
      const form = new FormData();
      form.append("file", file);
      form.append("encrypt", encrypt ? "true" : "false");
      return request<UploadDto>("/api/ipfs/upload", { method: "POST", body: form }, token);
    }

    const totalChunks = Math.ceil(file.size / CHUNK_BYTES);
    const uploadId =
      typeof crypto !== "undefined" && "randomUUID" in crypto
        ? crypto.randomUUID()
        : `${Date.now()}-${Math.random().toString(36).slice(2)}`;

    let finalResult: UploadDto | null = null;
    for (let idx = 0; idx < totalChunks; idx++) {
      onProgress?.(`Uploading chunk ${idx + 1} of ${totalChunks}…`);
      const slice = file.slice(idx * CHUNK_BYTES, Math.min((idx + 1) * CHUNK_BYTES, file.size));
      const form = new FormData();
      form.append("upload_id", uploadId);
      form.append("chunk_index", String(idx));
      form.append("total_chunks", String(totalChunks));
      form.append("filename", file.name);
      form.append("mime_type", file.type || "application/octet-stream");
      form.append("encrypt", encrypt ? "true" : "false");
      form.append("chunk", slice, `${file.name}.part${idx}`);

      const res = await request<UploadDto | { status: string }>(
        "/api/ipfs/upload/chunk",
        { method: "POST", body: form },
        token
      );
      if (idx === totalChunks - 1) {
        finalResult = res as UploadDto;
      }
    }
    if (!finalResult) throw new Error("Chunked upload did not return IPFS metadata");
    return finalResult;
  },

  listAssets: (params: {
    q?: string;
    visibility?: VisibilityName | "";
    sort?: string;
    owner?: string;
    includeInactive?: boolean;
    limit?: number;
    offset?: number;
  }) => {
    const sp = new URLSearchParams();
    if (params.q) sp.set("q", params.q);
    if (params.visibility) sp.set("visibility", params.visibility);
    if (params.sort) sp.set("sort", params.sort);
    if (params.owner) sp.set("owner", params.owner);
    if (params.includeInactive) sp.set("include_inactive", "true");
    if (params.limit) sp.set("limit", String(params.limit));
    if (params.offset) sp.set("offset", String(params.offset));
    const qs = sp.toString();
    return request<AssetPageDto>(`/api/assets${qs ? `?${qs}` : ""}`);
  },

  syncAssets: () => request<{ applied: number; indexedBlock: number | null }>("/api/assets/sync", { method: "POST" }),

  getAsset: (id: number, refresh = false) =>
    request<AssetDto>(`/api/assets/${id}${refresh ? "?refresh=true" : ""}`),

  checkAccess: (id: number, account?: string, token?: string | null) => {
    const qs = account ? `?account=${encodeURIComponent(account)}` : "";
    return request<AccessDto>(`/api/assets/${id}/access${qs}`, {}, token);
  },

  listGrants: (id: number) => request<GrantDto[]>(`/api/assets/${id}/grants`),

  verifyIntegrity: (id: number, token?: string | null) =>
    request<VerifyDto>(`/api/assets/${id}/verify`, {}, token),

  async downloadAsset(
    id: number,
    fallbackFilename: string,
    token?: string | null,
    expectedSize?: number
  ): Promise<{ filename: string; verified: boolean }> {
    const baseHeaders: Record<string, string> = {};
    if (token) baseHeaders["Authorization"] = `Bearer ${token}`;

    let blob: Blob;
    let disp = "";
    let verified = false;

    if (expectedSize && expectedSize > CHUNK_BYTES) {
      const parts: BlobPart[] = [];
      let mime = "application/octet-stream";
      for (let start = 0; start < expectedSize; start += CHUNK_BYTES) {
        const end = Math.min(start + CHUNK_BYTES - 1, expectedSize - 1);
        const res = await fetch(`${getApiBase()}/api/assets/${id}/download`, {
          headers: { ...baseHeaders, Range: `bytes=${start}-${end}` },
        });
        if (!res.ok) {
          let detail = `Download failed (HTTP ${res.status})`;
          try {
            const err = await res.json();
            if (typeof err.detail === "string") detail = err.detail;
          } catch {
            // ignore
          }
          throw new ApiError(res.status, detail);
        }
        disp = res.headers.get("Content-Disposition") || disp;
        verified = res.headers.get("X-Etheros-Verified") === "true" || verified;
        mime = res.headers.get("Content-Type") || mime;
        parts.push(await res.arrayBuffer());
        if (res.status === 200) break;
      }
      blob = new Blob(parts, { type: mime });
    } else {
      const res = await fetch(`${getApiBase()}/api/assets/${id}/download`, {
        headers: baseHeaders,
      });
      if (!res.ok) {
        let detail = `Download failed (HTTP ${res.status})`;
        try {
          const err = await res.json();
          if (typeof err.detail === "string") detail = err.detail;
        } catch {
          // ignore
        }
        throw new ApiError(res.status, detail);
      }
      blob = await res.blob();
      disp = res.headers.get("Content-Disposition") || "";
      verified = res.headers.get("X-Etheros-Verified") === "true";
    }

    const match = disp.match(/filename\*=UTF-8''([^;]+)/i);
    const filename = match ? decodeURIComponent(match[1]) : fallbackFilename;

    const url = URL.createObjectURL(blob);
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = filename;
    document.body.appendChild(anchor);
    anchor.click();
    anchor.remove();
    URL.revokeObjectURL(url);
    return { filename, verified };
  },

  getVault: (address?: string, token?: string | null) => {
    const qs = address ? `?address=${encodeURIComponent(address)}` : "";
    return request<VaultDto>(`/api/vault${qs}`, {}, token);
  },

  listActivity: (params: { assetId?: number; address?: string; limit?: number } = {}) => {
    const sp = new URLSearchParams();
    if (params.assetId !== undefined) sp.set("asset_id", String(params.assetId));
    if (params.address) sp.set("address", params.address);
    if (params.limit) sp.set("limit", String(params.limit));
    const qs = sp.toString();
    return request<ActivityDto[]>(`/api/activity${qs ? `?${qs}` : ""}`);
  },

  // --- Compute-to-Data ---
  computeInfo: () => request<ComputeInfoDto>("/api/compute/info"),

  listScripts: (token: string) => request<ScriptDto[]>("/api/compute/scripts", {}, token),

  createScript: (
    payload: { name: string; description: string; filename: string; code: string },
    token: string
  ) =>
    request<ScriptDto>(
      "/api/compute/scripts",
      { method: "POST", body: JSON.stringify(payload) },
      token
    ),

  uploadScriptFile: (file: File, name: string, description: string, token: string) => {
    const form = new FormData();
    form.append("file", file);
    form.append("name", name);
    form.append("description", description);
    return request<ScriptDto>("/api/compute/scripts/upload", { method: "POST", body: form }, token);
  },

  deleteScript: async (scriptId: number, token: string): Promise<void> => {
    const res = await fetch(`${getApiBase()}/api/compute/scripts/${scriptId}`, {
      method: "DELETE",
      headers: { Authorization: `Bearer ${token}` },
    });
    if (!res.ok) throw new ApiError(res.status, `Failed to delete script (HTTP ${res.status})`);
  },

  runComputeJob: (assetId: number, scriptId: number, token: string) =>
    request<JobDto>(
      "/api/compute/jobs",
      { method: "POST", body: JSON.stringify({ assetId, scriptId }) },
      token
    ),

  listComputeJobs: (token: string, params: { assetId?: number; scriptId?: number } = {}) => {
    const sp = new URLSearchParams();
    if (params.assetId !== undefined) sp.set("asset_id", String(params.assetId));
    if (params.scriptId !== undefined) sp.set("script_id", String(params.scriptId));
    const qs = sp.toString();
    return request<JobDto[]>(`/api/compute/jobs${qs ? `?${qs}` : ""}`, {}, token);
  },

  async downloadJobResult(jobId: number, fallbackFilename: string, token: string): Promise<void> {
    const res = await fetch(`${getApiBase()}/api/compute/jobs/${jobId}/result`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    if (!res.ok) {
      let detail = `Download failed (HTTP ${res.status})`;
      try {
        const err = await res.json();
        if (typeof err.detail === "string") detail = err.detail;
      } catch {
        // ignore
      }
      throw new ApiError(res.status, detail);
    }
    const blob = await res.blob();
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = fallbackFilename;
    document.body.appendChild(anchor);
    anchor.click();
    anchor.remove();
    URL.revokeObjectURL(url);
  },
};
