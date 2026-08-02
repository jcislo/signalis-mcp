import { privateKeyToAccount } from "viem/accounts";
import type { PrivateKeyAccount } from "viem";

/** Signalis API base URL. Override with SIGNALIS_API_URL (e.g. a local dev instance). */
export const BASE_URL =
  process.env.SIGNALIS_API_URL || "https://api.signalis.dev";

const REQUEST_TIMEOUT_MS = 30_000;

/** Fetch with a 30s abort. `init` may carry method/headers/body. */
export function fetchWithTimeout(
  fetchFn: typeof fetch,
  url: string,
  init?: RequestInit,
): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
  return fetchFn(url, { ...init, signal: controller.signal }).finally(() =>
    clearTimeout(timer),
  );
}

/**
 * True when the Signalis API is running in `mode: mock` (no real chain settlement).
 * Determined once from GET /health and cached for the process lifetime — the
 * server does not change modes while running. Any failure to reach /health is
 * treated as NOT mock (fall through to the live x402 flow) and is not cached.
 */
let mockModePromise: Promise<boolean> | undefined;
export function isMockMode(): Promise<boolean> {
  if (mockModePromise) return mockModePromise;
  const p = (async (): Promise<boolean> => {
    const res = await fetchWithTimeout(fetch, `${BASE_URL}/health`);
    if (!res.ok) throw new Error(`health ${res.status}`);
    const body = (await res.json()) as { mode?: string };
    return body.mode === "mock";
  })().catch(() => {
    // Do not cache a failed probe — allow a later call to retry.
    mockModePromise = undefined;
    return false;
  });
  mockModePromise = p;
  return p;
}

/**
 * Resolve the wallet account from PRIVATE_KEY. Only ever called on the live
 * payment path (mock mode uses a synthetic payer), so a missing/invalid key here
 * is a user-facing "cannot pay live" state surfaced by the paid tools.
 */
export function getAccount(): PrivateKeyAccount {
  const privateKey = process.env.PRIVATE_KEY;
  if (!privateKey) {
    throw new Error(
      "PRIVATE_KEY environment variable is required to pay for Signalis calls on a live API. " +
        "Set it to your wallet private key (0x-prefixed hex) with USDC on Base Mainnet.",
    );
  }
  try {
    return privateKeyToAccount(privateKey as `0x${string}`);
  } catch {
    throw new Error(
      "PRIVATE_KEY is invalid. Expected a 0x-prefixed 64-character hex string (32 bytes).",
    );
  }
}
