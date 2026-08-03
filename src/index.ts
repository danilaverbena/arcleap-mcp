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
    title: "Список сетей",
    description:
      "Возвращает поддерживаемые сети и их CCTP-домены. Используй ключи сетей (например base, arbitrum) в остальных инструментах.",
    inputSchema: {
      mode: z.enum(["mainnet", "testnet"]).optional()
        .describe("Фильтр по среде. По умолчанию — все."),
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
    title: "Оценка перевода",
    description:
      "Проверяет маршрут без отправки транзакций: балансы USDC и газа, комиссию протокола, лимиты. Вызывай перед bridge_start.",
    inputSchema: {
      from: z.string().describe("Ключ исходной сети, например base"),
      to: z.string().describe("Ключ целевой сети, например arbitrum"),
      amount: z.string().describe("Сумма USDC, например 10.5"),
      recipient: z.string().optional()
        .describe("Адрес получателя. По умолчанию — адрес кошелька агента."),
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
    title: "Начать перевод",
    description:
      "Выполняет approve и сжигание USDC в исходной сети и сразу возвращает transferId. " +
      "Выпуск в целевой сети выполняется отдельно через bridge_status. " +
      "ОБЯЗАТЕЛЬНО передавай idempotencyKey: при повторном вызове с тем же ключом " +
      "перевод не будет продублирован. Для проверки без трат используй dryRun.",
    inputSchema: {
      from: z.string(),
      to: z.string(),
      amount: z.string(),
      recipient: z.string().optional(),
      idempotencyKey: z.string().optional()
        .describe("Уникальный ключ операции — защита от двойного сжигания средств"),
      dryRun: z.boolean().optional()
        .describe("true — только проверки, без транзакций"),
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
    title: "Статус и завершение перевода",
    description:
      "Проверяет готовность аттестации Circle и, когда она готова, выпускает USDC в целевой сети. " +
      "Вызывать повторно безопасно: выпуск произойдёт только один раз. " +
      "Если аттестация ещё не готова — подожди минуту и вызови снова.",
    inputSchema: {
      transferId: z.string(),
      autoMint: z.boolean().optional()
        .describe("false — только проверить аттестацию, не выпускать"),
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
    title: "История и аудит",
    description:
      "Список последних переводов и журнал операций. Полезно, чтобы понять, есть ли незавершённые переводы, которые нужно добить через bridge_status.",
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
    title: "Кошелёк агента",
    description:
      "Показывает адрес и тип подписанта, а также текущие лимиты. Ключи никогда не возвращаются.",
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
