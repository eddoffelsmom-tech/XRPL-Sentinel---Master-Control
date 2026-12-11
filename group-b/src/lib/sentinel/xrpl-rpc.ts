// Read-only XRPL JSON-RPC over fetch. No signing, no submit methods: an allowlist enforces that.
import type { Network } from "./xrpl-utils";
import type { SentinelSettings } from "./settings";

const READ_ONLY_METHODS = new Set([
  "server_info",
  "account_info",
  "account_lines",
  "account_offers",
  "amm_info",
  "book_offers",
  "ledger",
]);

export class RpcError extends Error {
  constructor(
    public readonly code: string,
    message?: string,
  ) {
    super(message ?? code);
  }
}

export function endpointFor(settings: SentinelSettings, network: Network | string): string {
  const url = (settings.endpoints as Record<string, string>)[network];
  if (!url) throw new RpcError("noEndpoint", `no endpoint for ${network}`);
  return url;
}

export async function rpc<T = Record<string, unknown>>(
  url: string,
  method: string,
  params: Record<string, unknown>,
  timeoutMs: number,
): Promise<T> {
  if (!READ_ONLY_METHODS.has(method)) throw new RpcError("forbiddenMethod", `method ${method} is not allowed`);
  const res = await fetch(url, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ method, params: [params] }),
    signal: AbortSignal.timeout(timeoutMs),
    cache: "no-store",
  });
  if (!res.ok) throw new RpcError("http", `HTTP ${res.status} from ${new URL(url).host}`);
  const json = (await res.json()) as { result?: Record<string, unknown> };
  const result = json.result;
  if (!result) throw new RpcError("badResponse", "missing result");
  if (result.status === "error") throw new RpcError(String(result.error ?? "error"), String(result.error_message ?? result.error));
  return result as T;
}

/** Follow `marker` pagination for list methods (bounded). */
export async function rpcPaged<T>(
  url: string,
  method: string,
  params: Record<string, unknown>,
  listKey: string,
  timeoutMs: number,
  maxPages = 6,
): Promise<T[]> {
  const out: T[] = [];
  let marker: unknown = undefined;
  for (let i = 0; i < maxPages; i++) {
    const r: Record<string, unknown> = await rpc(url, method, { ...params, limit: 400, ...(marker ? { marker } : {}) }, timeoutMs);
    out.push(...((r[listKey] as T[] | undefined) ?? []));
    marker = r.marker;
    if (!marker) return out;
  }
  throw new RpcError("tooManyPages", `${method} exceeded ${maxPages} pages`);
}
