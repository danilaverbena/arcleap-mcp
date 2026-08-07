#!/usr/bin/env node
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";
import { CHAINS } from "./chains.js";
import { poll, quote, start } from "./bridge.js";
import { signerFromEnv, type Signer } from "./signers.js";
import { store, stateFilePath } from "./store.js";

/**
 * MCP-сервер моста USDC (Circle CCTP V2) для ИИ-агентов.
 *
 * Модель работы намеренно асинхронная: bridge_start возвращается сразу после
 * сжигания, а выпуск выполняется отдельным вызовом bridge_status. Это
 * позволяет агенту не висеть в ожидании аттестации и корректно продолжить
 * работу даже после перезапуска.
 */

const json = (data: unknown) => ({
  content: [{ type: "text" as const, text: JSON.stringify(data, null, 2) }],
});

const fail = (e: unknown) => ({
  content: [
    {
      type: "text" as const,
      text: JSON.stringify(
        { error: e instanceof Error ? e.message : String(e) },
        null,
        2,
      ),
    },
  ],
  isError: true,
});

let cachedSigner: Signer | null = null;
async function getSigner(): Promise<Signer> {
  if (!cachedSigner) cachedSigner = await signerFromEnv();
  return cachedSigner;
}

const server = new McpServer({ name: "arcleap-bridge", version: "0.1.0" });

server.registerTool(
  "bridge_list_chains",
  {
    title: "List chains",
    description:
      "Returns supported chains with their CCTP domain IDs. Use the chain keys (for example base, arbitrum) in every other tool.",
    inputSchema: {
      mode: z.enum(["mainnet", "testnet"]).optional()
        .describe("Filter by environment. Defaults to all."),
    },
  },
  async ({ mode }) => {
    const list = CHAINS.filter((c) => !mode || c.mode === mode).map((c) => ({
      key: c.key,
      name: c.name,
      mode: c.mode,
      chainId: c.chain.id,
      cctpDomain: c.domain,
      usdc: c.usdc,
    }));
    return json({ chains: list });
  },
);

server.registerTool(
  "bridge_quote",
  {
    title: "Quote a transfer",
    description:
      "Validates a route without sending anything: USDC and gas balances, protocol fee, spend limits. Call this before bridge_start.",
    inputSchema: {
      from: z.string().describe("Source chain key, for example base"),
      to: z.string().describe("Destination chain key, for example arbitrum"),
      amount: z.string().describe("USDC amount, for example 10.5"),
      recipient: z.string().optional()
        .describe("Recipient address. Defaults to the agent wallet address."),
    },
  },
  async (args) => {
    try {
      return json(await quote({ signer: await getSigner(), ...args }));
    } catch (e) {
      return fail(e);
    }
  },
);

server.registerTool(
  "bridge_start",
  {
    title: "Start a transfer",
    description:
      "Performs approve and burns USDC on the source chain, then returns a transferId immediately. " +
      "Minting on the destination chain happens separately via bridge_status. " +
      "ALWAYS pass an idempotencyKey: repeating the call with the same key returns the existing " +
      "transfer instead of moving funds twice. Use dryRun to validate without spending.",
    inputSchema: {
      from: z.string(),
      to: z.string(),
      amount: z.string(),
      recipient: z.string().optional(),
      idempotencyKey: z.string().optional()
        .describe("Unique operation key. Protects against burning funds twice on retries."),
      dryRun: z.boolean().optional()
        .describe("true runs validation only, sends no transactions"),
    },
  },
  async (args) => {
    try {
      return json(await start({ signer: await getSigner(), ...args }));
    } catch (e) {
      return fail(e);
    }
  },
);

server.registerTool(
  "bridge_status",
  {
    title: "Check status and complete a transfer",
    description:
      "Checks whether the Circle attestation is ready and, once it is, mints USDC on the destination chain. " +
      "Safe to call repeatedly: the mint happens only once. " +
      "If the attestation is not ready, wait about a minute and call again.",
    inputSchema: {
      transferId: z.string(),
      autoMint: z.boolean().optional()
        .describe("false checks the attestation only, without minting"),
    },
  },
  async ({ transferId, autoMint }) => {
    try {
      return json(await poll({ signer: await getSigner(), transferId, autoMint }));
    } catch (e) {
      return fail(e);
    }
  },
);

server.registerTool(
  "bridge_history",
  {
    title: "History and audit log",
    description:
      "Lists recent transfers and the audit log. Use it to find unfinished transfers that still need to be completed via bridge_status.",
    inputSchema: {
      limit: z.number().optional(),
      includeAudit: z.boolean().optional(),
    },
  },
  async ({ limit, includeAudit }) => {
    try {
      const transfers = await store.list(limit ?? 20);
      const unfinished = transfers.filter(
        (t) => t.status === "burned" || t.status === "attested",
      );
      return json({
        stateFile: stateFilePath,
        transfers,
        unfinished: unfinished.map((t) => t.id),
        audit: includeAudit ? await store.auditLog(limit ?? 50) : undefined,
      });
    } catch (e) {
      return fail(e);
    }
  },
);

server.registerTool(
  "bridge_wallet_info",
  {
    title: "Agent wallet info",
    description:
      "Shows the signer address, signer type and current spend limits. Keys are never returned.",
    inputSchema: {},
  },
  async () => {
    try {
      const signer = await getSigner();
      return json({
        address: signer.address,
        signerKind: signer.kind,
        limits: {
          maxPerTransferUSDC: Number(process.env.ARCLEAP_MAX_PER_TRANSFER || 100),
          maxDailyUSDC: Number(process.env.ARCLEAP_MAX_DAILY || 500),
          spentLast24hMainnet: await store.spentLast24h("mainnet"),
        },
      });
    } catch (e) {
      return fail(e);
    }
  },
);

const transport = new StdioServerTransport();
await server.connect(transport);
console.error("arcleap-bridge MCP server started");
