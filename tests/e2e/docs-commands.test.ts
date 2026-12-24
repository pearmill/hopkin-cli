import { describe, it, expect, beforeAll, beforeEach, afterAll, afterEach } from "vitest";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { spawnCLI } from "../helpers/spawn-cli.js";
import { createTempConfig, type TempConfigContext } from "../helpers/temp-config.js";
import { writeToolsCache } from "../../src/core/tool-discovery.js";
import type { JSONSchema, MCPTool, ToolsCacheEntry } from "../../src/types.js";

// Command shapes printed on hopkin.ai/docs, run through the real binary: cli.ts
// takes --account, --limit and --fields out of argv before the router sees them,
// so a buildArgs test alone does not show that they reach the server.

const tool = (name: string, properties: JSONSchema["properties"], required: string[] = []): MCPTool => ({
  name,
  description: name,
  inputSchema: { type: "object", properties, required },
});

const string = { type: "string" };
const integer = { type: "integer" };
const array = { type: "array" };

const TOOLS: Record<string, MCPTool[]> = {
  meta: [
    tool("meta_ads_get_insights", { account_id: string, fields: array, limit: integer }, ["account_id"]),
    tool("meta_ads_get_competitor_ad", { ad_id: string }, ["ad_id"]),
  ],
  microsoft: [
    tool("microsoft_ads_list_ads", { account_id: string, ad_group_ids: array, limit: integer }, ["account_id"]),
  ],
  x: [tool("x_ads_list_campaigns", { account_id: string, status: array, limit: integer }, ["account_id"])],
  organic: [
    tool("organic_social_ping", {}),
    tool("organic_social_track_account", { network: string, account: string }, ["network", "account"]),
  ],
};

describe("commands as printed in the docs", () => {
  let ctx: TempConfigContext;
  let server: http.Server;
  let calls: { name: string; arguments: Record<string, unknown> }[];

  beforeAll(async () => {
    server = http.createServer((req, res) => {
      const body: Buffer[] = [];
      req.on("data", (chunk: Buffer) => body.push(chunk));
      req.on("end", () => {
        const { method, params } = JSON.parse(Buffer.concat(body).toString());
        if (method === "tools/call") calls.push(params);
        const text = JSON.stringify([{ id: "1", name: "Summer" }]);
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ result: { tools: [], content: [{ type: "text", text }] } }));
      });
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  });

  afterAll(() => new Promise((resolve) => server.close(resolve)));

  beforeEach(() => {
    calls = [];
    ctx = createTempConfig();
    const server_url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const entries: Record<string, ToolsCacheEntry> = {};
    for (const [platform, tools] of Object.entries(TOOLS)) {
      entries[platform] = { platform, tools, fetched_at: Date.now(), server_url };
    }
    writeToolsCache({ version: 1, entries }, ctx.dir);
  });

  afterEach(() => ctx.cleanup());

  const run = (...args: string[]) =>
    spawnCLI(args, { env: { HOPKIN_CONFIG_DIR: ctx.dir, HOPKIN_API_KEY: "hpk_test" } });

  it.each<[string[], string, Record<string, unknown>]>([
    [["organic", "ping"], "organic_social_ping", {}],
    [
      ["organic", "track-account", "--network", "tiktok", "--account", "@nike"],
      "organic_social_track_account",
      { network: "tiktok", account: "@nike" },
    ],
    [
      ["microsoft", "ads", "list", "--account", "123", "--ad-group-ids", '["987654321"]', "--limit", "5"],
      "microsoft_ads_list_ads",
      { account_id: "123", ad_group_ids: ["987654321"], limit: 5 },
    ],
    [
      ["x", "campaigns", "list", "--account", "18ce54d4x5t", "--status", '["ACTIVE","PAUSED"]'],
      "x_ads_list_campaigns",
      { account_id: "18ce54d4x5t", status: ["ACTIVE", "PAUSED"] },
    ],
    [["meta", "competitor-ad", "get", "--ad-id", "uuid-1"], "meta_ads_get_competitor_ad", { ad_id: "uuid-1" }],
  ])("%j", async (args, name, expected) => {
    const result = await run(...args);
    expect(result.stderr).toBe("");
    expect(calls).toEqual([{ name, arguments: expected }]);
  });

  it("does not send --limit to a tool without a limit parameter", async () => {
    await run("meta", "competitor-ad", "get", "--ad-id", "uuid-1", "--limit", "5");
    expect(calls[0].arguments).toEqual({ ad_id: "uuid-1" });
  });

  it("ignores a --limit that is not a number", async () => {
    await run("meta", "insights", "get", "--account", "act_1", "--limit", "abc");
    expect(calls[0].arguments).toEqual({ account_id: "act_1" });
  });

  it("sends a JSON array in --fields to a tool that has a fields parameter, without filtering the output", async () => {
    const result = await run("meta", "insights", "get", "--account", "act_1", "--fields", '["reach","spend"]');
    expect(calls[0].arguments).toEqual({ account_id: "act_1", fields: ["reach", "spend"] });
    expect(JSON.parse(result.stdout)).toEqual([{ id: "1", name: "Summer" }]);
  });

  it("keeps a comma list in --fields as the output column filter", async () => {
    const result = await run("meta", "insights", "get", "--account", "act_1", "--fields", "name");
    expect(calls[0].arguments).toEqual({ account_id: "act_1" });
    expect(JSON.parse(result.stdout)).toEqual([{ name: "Summer" }]);
  });
});
