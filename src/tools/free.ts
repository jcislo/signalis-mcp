import { z } from "zod";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { BASE_URL, fetchWithTimeout } from "../client.js";
import { errorResult } from "./error.js";

type ToolResult = {
  content: { type: "text"; text: string }[];
  isError?: true;
};

function jsonResult(data: unknown): ToolResult {
  return { content: [{ type: "text", text: JSON.stringify(data, null, 2) }] };
}

async function freeGet(path: string): Promise<ToolResult> {
  const res = await fetchWithTimeout(fetch, `${BASE_URL}${path}`);
  if (!res.ok) return errorResult(res);
  return jsonResult(await res.json());
}

// ── Handlers (plain async fns so scripts/tests can call them directly) ──

export async function getBrief(): Promise<ToolResult> {
  return freeGet(`/v1/intelligence/brief`);
}

export async function getIndex(): Promise<ToolResult> {
  return freeGet(`/v1/intelligence/index`);
}

export async function getSample(): Promise<ToolResult> {
  return freeGet(`/v1/intelligence/sample`);
}

export async function getLatest(): Promise<ToolResult> {
  return freeGet(`/v1/intelligence/latest`);
}

interface FeedbackArgs {
  digestId: string;
  rating: "good" | "bad";
  digestType?: string;
  comment?: string;
}
export async function submitFeedback(args: FeedbackArgs): Promise<ToolResult> {
  const res = await fetchWithTimeout(fetch, `${BASE_URL}/v1/intelligence/feedback`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(args),
  });
  if (!res.ok) return errorResult(res);
  return jsonResult(await res.json());
}

// ── Registration (thin wrappers over the handlers) ──

export function register(server: McpServer) {
  server.registerTool(
    "get_brief",
    {
      description:
        "Current Master Intelligence digest brief — title, executive summary, and overall sentiment (GET /v1/intelligence/brief). FREE, no wallet or API key required.",
    },
    () => getBrief(),
  );

  server.registerTool(
    "get_index",
    {
      description:
        "Poll target — returns the current master digest id, updatedAt, and nextExpected time (GET /v1/intelligence/index). Use it to detect a new digest before fetching. FREE, no wallet or API key required.",
    },
    () => getIndex(),
  );

  server.registerTool(
    "get_sample",
    {
      description:
        "Recent Master Intelligence digest sample showing the response structure (GET /v1/intelligence/sample). Use it to learn the contract before paying. FREE, no wallet or API key required.",
    },
    () => getSample(),
  );

  server.registerTool(
    "get_latest",
    {
      description:
        "Full Master Intelligence Digest with narratives, signals, and markdown analysis (GET /v1/intelligence/latest). FREE, no wallet or API key required.",
    },
    () => getLatest(),
  );

  server.registerTool(
    "submit_feedback",
    {
      description:
        "Submit quality feedback on a master digest (POST /v1/intelligence/feedback). FREE, no wallet or API key required.",
      inputSchema: {
        digestId: z.string().describe("The id of the digest you are rating"),
        rating: z
          .enum(["good", "bad"])
          .describe('Quality rating for the digest: "good" or "bad"'),
        digestType: z
          .string()
          .optional()
          .describe("Which digest type the feedback applies to"),
        comment: z.string().optional().describe("Optional free-text comment"),
      },
    },
    (args) => submitFeedback(args),
  );
}
