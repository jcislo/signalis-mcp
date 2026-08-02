import { z } from "zod";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { wrapFetchWithPayment, x402Client } from "@x402/fetch";
import { ExactEvmScheme, toClientEvmSigner } from "@x402/evm";
import { BASE_URL, fetchWithTimeout, getAccount, isMockMode } from "../client.js";
import { errorResult } from "./error.js";

type ToolResult = {
  content: { type: "text"; text: string }[];
  isError?: true;
};

function jsonResult(data: unknown): ToolResult {
  return { content: [{ type: "text", text: JSON.stringify(data, null, 2) }] };
}

function errText(text: string): ToolResult {
  return { content: [{ type: "text", text }], isError: true };
}

// Base mainnet CAIP-2 — the only rail this MCP pays on (wallet is EVM/EIP-3009).
// The Signalis API's 402 advertises the eip155:8453 (Base) USDC rail only; this MCP
// registers the Base scheme and the stock @x402/fetch V2 client selects the Base accept.
const BASE_MAINNET = "eip155:8453";

// Fallback mock payer when no PRIVATE_KEY is set. 0x + 40 chars.
const MOCK_DEV_PAYER = "0x0000000000000000000000000000000000mcpDEV";

/** Build the base64 `x-mock-payment` header the mock plane reads: base64(JSON{payer, nonce}). */
function buildMockPaymentHeader(payer: string): string {
  const nonce = `mock-mcp-${Date.now()}-${Math.random().toString(36).slice(2)}`;
  const body = { payer, nonce };
  return Buffer.from(JSON.stringify(body), "utf8").toString("base64");
}

/** Lazily-built live x402 fetch (Base exact/EIP-3009), memoized per process. */
let liveFetch: ((input: string, init?: RequestInit) => Promise<Response>) | undefined;
function getLiveFetch(): (input: string, init?: RequestInit) => Promise<Response> {
  if (liveFetch) return liveFetch;
  const account = getAccount(); // throws a clear error if PRIVATE_KEY is unset/invalid
  const signer = toClientEvmSigner(account);
  const client = new x402Client().register(BASE_MAINNET, new ExactEvmScheme(signer));
  const wrapped = wrapFetchWithPayment(fetch, client);
  liveFetch = (input, init) => wrapped(input, init);
  return liveFetch;
}

/**
 * Core pay-per-call flow shared by every paid tool.
 *
 * 1. GET the endpoint with no payment.
 * 2. 200 → return the JSON verbatim.
 * 3. 402 → pay and retry:
 *      - mock mode: retry once with the `x-mock-payment` header.
 *      - live mode with a wallet: use @x402/fetch's wrapFetchWithPayment (standard V2
 *        exact flow on Base) and retry.
 *      - live mode with NO wallet: surface the 402 price terms rather than paying.
 *
 * COMPUTE-FIRST-SETTLE-AFTER: Signalis computes the full result BEFORE settling, so a
 * buyer is never charged for a 4xx/5xx answer.
 */
async function paidGet(path: string): Promise<ToolResult> {
  const url = `${BASE_URL}${path}`;

  // 1) First attempt with no payment.
  const first = await fetchWithTimeout(fetch, url);
  if (first.ok) return jsonResult(await first.json());
  if (first.status !== 402) return errorResult(first);

  // 2) 402 → settle and retry.
  const mock = await isMockMode();
  if (mock) {
    let payer = MOCK_DEV_PAYER;
    if (process.env.PRIVATE_KEY) {
      try {
        payer = getAccount().address;
      } catch {
        payer = MOCK_DEV_PAYER;
      }
    }
    const res = await fetchWithTimeout(fetch, url, {
      headers: { "x-mock-payment": buildMockPaymentHeader(payer) },
    });
    if (!res.ok) return errorResult(res);
    return jsonResult(await res.json());
  }

  // Live: requires a funded wallet. With no PRIVATE_KEY, surface the 402 price terms.
  if (!process.env.PRIVATE_KEY) {
    return errorResult(first);
  }
  let payFetch;
  try {
    payFetch = getLiveFetch();
  } catch (e) {
    return errText(
      "This Signalis call requires payment (HTTP 402) and the API is in LIVE mode, but " +
        (e as Error).message,
    );
  }
  const res = await payFetch(url);
  if (!res.ok) return errorResult(res);
  return jsonResult(await res.json());
}

function buildQuery(params: Record<string, string | undefined>): string {
  const q = Object.entries(params)
    .filter(([, v]) => v !== undefined)
    .map(([k, v]) => `${k}=${encodeURIComponent(v as string)}`)
    .join("&");
  return q ? `?${q}` : "";
}

// ── Handlers ──

export async function getIntelligenceHistory({
  hours,
  limit,
}: {
  hours?: number;
  limit?: number;
}): Promise<ToolResult> {
  return paidGet(
    `/v1/intelligence/history${buildQuery({
      hours: hours === undefined ? undefined : String(hours),
      limit: limit === undefined ? undefined : String(limit),
    })}`,
  );
}

export async function getPulseNarratives(): Promise<ToolResult> {
  return paidGet(`/v1/pulse/narratives`);
}

export async function getPulseNarrative({ id }: { id: string }): Promise<ToolResult> {
  return paidGet(`/v1/pulse/narratives/${encodeURIComponent(id)}`);
}

export async function getPulseDigests({ since }: { since?: string }): Promise<ToolResult> {
  return paidGet(`/v1/pulse/digests${buildQuery({ since })}`);
}

export async function getPulseContentRecent(): Promise<ToolResult> {
  return paidGet(`/v1/pulse/content/recent`);
}

// ── Registration (thin wrappers) ──

const PAY_NOTE =
  "Pays USDC on Base via x402. Compute-first, settle-after — you are never charged for an error. " +
  "Set PRIVATE_KEY (wallet with USDC on Base Mainnet) to pay on a live API; without a key the call returns the 402 price terms.";

export function register(server: McpServer) {
  server.registerTool(
    "get_intelligence_history",
    {
      description:
        `PAID $0.03 via x402. Historical Master Intelligence digests over a 1-168 hour lookback. ${PAY_NOTE}`,
      inputSchema: {
        hours: z
          .number()
          .int()
          .optional()
          .describe("Lookback window in hours (1-168)"),
        limit: z
          .number()
          .int()
          .optional()
          .describe("Number of digests to return"),
      },
    },
    (args) => getIntelligenceHistory(args),
  );

  server.registerTool(
    "get_pulse_narratives",
    {
      description:
        `PAID $0.01 via x402. Active AI-business narratives with lifecycle stage and momentum. ${PAY_NOTE}`,
    },
    () => getPulseNarratives(),
  );

  server.registerTool(
    "get_pulse_narrative",
    {
      description:
        `PAID $0.01 via x402. Detail for one narrative — content items and source attribution. ${PAY_NOTE}`,
      inputSchema: {
        id: z.string().describe("Narrative id (from get_pulse_narratives)"),
      },
    },
    (args) => getPulseNarrative(args),
  );

  server.registerTool(
    "get_pulse_digests",
    {
      description:
        `PAID $0.03 via x402. Historical AI-business narrative digests. ${PAY_NOTE}`,
      inputSchema: {
        since: z
          .string()
          .optional()
          .describe("Return digests since this cursor/timestamp"),
      },
    },
    (args) => getPulseDigests(args),
  );

  server.registerTool(
    "get_pulse_content_recent",
    {
      description:
        `PAID $0.02 via x402. Raw scraped content items from the last 4 hours. ${PAY_NOTE}`,
    },
    () => getPulseContentRecent(),
  );
}
