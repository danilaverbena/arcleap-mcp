import fs from "node:fs";
import path from "node:path";

/**
 * Хранилище состояния переводов и журнал аудита.
 *
 * Зачем это агенту: перевод состоит из трёх шагов (сжигание → аттестация →
 * выпуск) и занимает минуты. Агент может упасть, потерять контекст или
 * повторить вызов. Состояние на диске позволяет продолжить с любого места,
 * а ключ идемпотентности не даёт сжечь средства дважды.
 */

export type TransferStatus =
  | "planned"
  | "burned"
  | "attested"
  | "minted"
  | "failed";

export interface Transfer {
  id: string;
  idempotencyKey?: string;
  mode: "mainnet" | "testnet";
  from: string;
  to: string;
  amount: string;
  recipient: string;
  sender: string;
  status: TransferStatus;
  burnTx?: string;
  mintTx?: string;
  message?: string;
  attestation?: string;
  error?: string;
  dryRun: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface AuditEntry {
  at: string;
  action: string;
  transferId?: string;
  detail?: Record<string, unknown>;
}

interface StateFile {
  transfers: Record<string, Transfer>;
  audit: AuditEntry[];
}

const STATE_DIR =
  process.env.ARCLEAP_STATE_DIR ||
  path.join(process.env.HOME || ".", ".arcleap-mcp");
const STATE_FILE = path.join(STATE_DIR, "state.json");

let queue: Promise<unknown> = Promise.resolve();

/** Последовательные операции: исключаем гонку при параллельных вызовах агента. */
function serialize<T>(fn: () => T | Promise<T>): Promise<T> {
  const next = queue.then(fn, fn);
  queue = next.catch(() => undefined);
  return next as Promise<T>;
}

function read(): StateFile {
  try {
    return JSON.parse(fs.readFileSync(STATE_FILE, "utf8")) as StateFile;
  } catch {
    return { transfers: {}, audit: [] };
  }
}

function write(state: StateFile) {
  fs.mkdirSync(STATE_DIR, { recursive: true });
  const tmp = `${STATE_FILE}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(state, null, 2));
  fs.renameSync(tmp, STATE_FILE); // атомарная замена
}

export const store = {
  get: (id: string) => serialize(() => read().transfers[id]),

  byIdempotencyKey: (key: string) =>
    serialize(() =>
      Object.values(read().transfers).find((t) => t.idempotencyKey === key),
    ),

  save: (t: Transfer) =>
    serialize(() => {
      const s = read();
      s.transfers[t.id] = { ...t, updatedAt: new Date().toISOString() };
      write(s);
      return s.transfers[t.id];
    }),

  patch: (id: string, patch: Partial<Transfer>) =>
    serialize(() => {
      const s = read();
      const cur = s.transfers[id];
      if (!cur) throw new Error(`Transfer ${id} not found`);
      s.transfers[id] = { ...cur, ...patch, updatedAt: new Date().toISOString() };
      write(s);
      return s.transfers[id];
    }),

  list: (limit = 50) =>
    serialize(() =>
      Object.values(read().transfers)
        .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
        .slice(0, limit),
    ),

  audit: (entry: Omit<AuditEntry, "at">) =>
    serialize(() => {
      const s = read();
      s.audit.push({ at: new Date().toISOString(), ...entry });
      if (s.audit.length > 5000) s.audit = s.audit.slice(-5000);
      write(s);
    }),

  auditLog: (limit = 100) =>
    serialize(() => read().audit.slice(-limit).reverse()),

  /** Сумма реально отправленных (не dry-run) переводов за последние 24 часа. */
  spentLast24h: (mode: "mainnet" | "testnet") =>
    serialize(() => {
      const since = Date.now() - 24 * 60 * 60 * 1000;
      return Object.values(read().transfers)
        .filter(
          (t) =>
            !t.dryRun &&
            t.mode === mode &&
            t.status !== "failed" &&
            t.status !== "planned" &&
            new Date(t.createdAt).getTime() >= since,
        )
        .reduce((sum, t) => sum + Number(t.amount), 0);
    }),
};

export const stateFilePath = STATE_FILE;
