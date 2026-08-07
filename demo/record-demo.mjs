#!/usr/bin/env node
/**
 * Демо для записи видео: проигрывает сценарий агента в терминале.
 *
 * Ничего не тратит и не требует средств — используется одноразовый
 * тестовый ключ, реальные транзакции не отправляются. Показывает:
 *   1) обнаружение инструментов MCP
 *   2) котировку с предупреждением про газ в целевой сети
 *   3) срабатывание лимита расходов
 *   4) dry-run
 *   5) идемпотентность
 *
 * Запуск:  node demo/record-demo.mjs
 */
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

const C = {
  dim: "\x1b[2m", bold: "\x1b[1m", reset: "\x1b[0m",
  blue: "\x1b[34m", green: "\x1b[32m", yellow: "\x1b[33m", red: "\x1b[31m",
};

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const PACE = Number(process.env.DEMO_PACE || 1600); // пауза между шагами

function step(n, title) {
  console.log(`\n${C.blue}${C.bold}[${n}] ${title}${C.reset}`);
  console.log(`${C.dim}${"─".repeat(64)}${C.reset}`);
}

function say(text) {
  console.log(`${C.dim}   ${text}${C.reset}`);
}

function show(obj, keys) {
  const data = keys
    ? Object.fromEntries(keys.filter((k) => k in obj).map((k) => [k, obj[k]]))
    : obj;
  console.log(
    JSON.stringify(data, null, 2)
      .split("\n")
      .map((l) => "   " + l)
      .join("\n"),
  );
}

const parse = (res) => JSON.parse(res.content[0].text);

console.log(`\n${C.bold}ArcLeap MCP — agent demo${C.reset}`);
console.log(`${C.dim}Native USDC bridging over Circle CCTP V2, driven by an AI agent${C.reset}`);

const transport = new StdioClientTransport({
  command: "node",
  args: [path.join(ROOT, "dist", "index.js")],
  env: {
    ...process.env,
    ARCLEAP_SIGNER: "privateKey",
    // Одноразовый ключ из публичной тестовой мнемоники. Средств нет,
    // реальные транзакции в этом демо не отправляются.
    ARCLEAP_PRIVATE_KEY:
      "0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d",
    ARCLEAP_STATE_DIR: path.join(ROOT, "demo", ".state"),
    ARCLEAP_MAX_PER_TRANSFER: "50",
    ARCLEAP_MAX_DAILY: "200",
  },
});

const client = new Client({ name: "arcleap-demo", version: "1.0.0" });
await client.connect(transport);

/* 1 — какие инструменты видит агент */
step(1, "Tool discovery — what the agent can call");
const { tools } = await client.listTools();
tools.forEach((t) => console.log(`   ${C.green}•${C.reset} ${t.name}`));
await sleep(PACE);

/* 2 — кошелёк и лимиты */
step(2, "Agent wallet and guardrails");
say("The private key never leaves the process. Only the address is exposed.");
show(parse(await client.callTool({ name: "bridge_wallet_info", arguments: {} })));
await sleep(PACE);

/* 3 — котировка */
step(3, "Quote — verify before spending anything");
const quote = parse(
  await client.callTool({
    name: "bridge_quote",
    arguments: { from: "base", to: "arbitrum", amount: "10" },
  }),
);
show(quote, ["from", "to", "amount", "protocolFee", "amountReceived", "warnings", "ok"]);
if (quote.warnings?.length) {
  say("Warnings are the point: this is how agents avoid stranding funds.");
}
await sleep(PACE);

/* 4 — лимит расходов */
step(4, "Spend limit — refused before any transaction is built");
const overLimit = parse(
  await client.callTool({
    name: "bridge_start",
    arguments: { from: "base", to: "arbitrum", amount: "999", idempotencyKey: "demo-over" },
  }),
);
console.log(`   ${C.red}✗${C.reset} ${overLimit.error}`);
await sleep(PACE);

/* 5 — dry-run */
step(5, "Dry run — full validation, nothing sent");
const dry = parse(
  await client.callTool({
    name: "bridge_start",
    arguments: {
      from: "base", to: "arbitrum", amount: "5",
      idempotencyKey: `demo-dry-${Date.now()}`, dryRun: true,
    },
  }),
);
show(dry, ["id", "status", "from", "to", "amount", "dryRun"]);
await sleep(PACE);

/* 6 — идемпотентность */
step(6, "Idempotency — the safeguard that matters most with agents");
say("Agents retry on error. Without this, a retry burns real funds twice.");
const key = `demo-idem-${Date.now()}`;
const first = parse(
  await client.callTool({
    name: "bridge_start",
    arguments: { from: "base", to: "arbitrum", amount: "5", idempotencyKey: key, dryRun: true },
  }),
);
const second = parse(
  await client.callTool({
    name: "bridge_start",
    arguments: { from: "base", to: "arbitrum", amount: "5", idempotencyKey: key, dryRun: true },
  }),
);
console.log(`   first  call → transfer ${first.id}`);
console.log(`   second call → transfer ${second.id}`);
console.log(
  first.id === second.id
    ? `   ${C.green}✓ same transfer returned — funds cannot be burned twice${C.reset}`
    : `   ${C.red}✗ different transfers${C.reset}`,
);
await sleep(PACE);

/* 7 — незавершённые переводы */
step(7, "Durable state — an agent that crashed can resume");
const history = parse(
  await client.callTool({ name: "bridge_history", arguments: { limit: 5 } }),
);
say(`Unfinished transfers waiting to be completed: ${history.unfinished.length}`);
say("bridge_status finishes the mint later, even hours after the burn.");

console.log(`\n${C.green}${C.bold}Demo complete.${C.reset}`);
console.log(`${C.dim}Docs and live API: https://arcleap.xyz/agents${C.reset}\n`);

await client.close();
process.exit(0);
