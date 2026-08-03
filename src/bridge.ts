import { formatUnits, parseUnits } from "viem";
import { randomUUID } from "node:crypto";
import {
  BYTES32_ZERO,
  ERC20_ABI,
  FINALITY_STANDARD,
  IRIS_HOST,
  MESSAGE_TRANSMITTER,
  MESSAGE_TRANSMITTER_ABI,
  TOKEN_MESSENGER,
  TOKEN_MESSENGER_ABI,
  getChain,
  toBytes32,
  type ChainEntry,
} from "./chains.js";
import { publicClientFor, type Signer } from "./signers.js";
import { store, type Transfer } from "./store.js";

const MAX_PER_TRANSFER = Number(process.env.ARCLEAP_MAX_PER_TRANSFER || 100);
const MAX_DAILY = Number(process.env.ARCLEAP_MAX_DAILY || 500);

export interface Quote {
  from: string;
  to: string;
  amount: string;
  recipient: string;
  sender: string;
  usdcBalance: string;
  nativeBalanceSource: string;
  nativeBalanceDestination: string;
  protocolFee: string;
  amountReceived: string;
  transferType: "standard";
  limits: { perTransfer: number; daily: number; spentLast24h: number };
  warnings: string[];
  ok: boolean;
}

function assertSameMode(a: ChainEntry, b: ChainEntry) {
  if (a.mode !== b.mode) {
    throw new Error(
      `Нельзя переводить между средами: ${a.name} (${a.mode}) → ${b.name} (${b.mode})`,
    );
  }
}

/** Проверка лимитов. Отдельно от исполнения, чтобы её можно было вызвать в quote. */
async function checkLimits(amount: number, mode: "mainnet" | "testnet") {
  const warnings: string[] = [];
  if (mode === "mainnet") {
    if (amount > MAX_PER_TRANSFER) {
      throw new Error(
        `Сумма ${amount} USDC превышает лимит на один перевод (${MAX_PER_TRANSFER}). ` +
          "Измените ARCLEAP_MAX_PER_TRANSFER, если это осознанное решение.",
      );
    }
    const spent = await store.spentLast24h(mode);
    if (spent + amount > MAX_DAILY) {
      throw new Error(
        `Суточный лимит исчерпан: уже ${spent} USDC из ${MAX_DAILY}, запрошено ещё ${amount}.`,
      );
    }
    if (spent + amount > MAX_DAILY * 0.8) {
      warnings.push(`Приближение к суточному лимиту: ${spent + amount} из ${MAX_DAILY} USDC`);
    }
  }
  return warnings;
}

export async function quote(params: {
  signer: Signer;
  from: string;
  to: string;
  amount: string;
  recipient?: string;
}): Promise<Quote> {
  const src = getChain(params.from);
  const dst = getChain(params.to);
  assertSameMode(src, dst);
  if (src.key === dst.key) throw new Error("Сети отправления и получения совпадают");

  const amountUnits = parseUnits(params.amount, 6);
  const sender = params.signer.address;
  const recipient = (params.recipient || sender) as `0x${string}`;
  const warnings: string[] = [];

  const srcPub = publicClientFor(src.chain);
  const dstPub = publicClientFor(dst.chain);

  const [usdcBalance, nativeSrc, nativeDst] = await Promise.all([
    srcPub.readContract({
      address: src.usdc,
      abi: ERC20_ABI,
      functionName: "balanceOf",
      args: [sender],
    }) as Promise<bigint>,
    srcPub.getBalance({ address: sender }),
    dstPub.getBalance({ address: recipient }),
  ]);

  let protocolFee = BigInt(0);
  try {
    protocolFee = (await srcPub.readContract({
      address: TOKEN_MESSENGER[src.mode],
      abi: TOKEN_MESSENGER_ABI,
      functionName: "getMinFeeAmount",
      args: [amountUnits],
    })) as bigint;
  } catch {
    warnings.push("Не удалось прочитать комиссию протокола, используется 0");
  }

  if (usdcBalance < amountUnits) {
    warnings.push(
      `Недостаточно USDC: есть ${formatUnits(usdcBalance, 6)}, нужно ${params.amount}`,
    );
  }
  if (nativeSrc === BigInt(0)) {
    warnings.push(`Нет газа в сети ${src.name} — сжигание не пройдёт`);
  }
  if (nativeDst === BigInt(0)) {
    warnings.push(
      `Нет газа в сети ${dst.name} у получателя — выпуск (mint) не пройдёт. ` +
        "Пополните нативный токен до старта.",
    );
  }

  const limitWarnings = await checkLimits(Number(params.amount), src.mode).catch(
    (e: Error) => {
      warnings.push(e.message);
      return [] as string[];
    },
  );

  return {
    from: src.key,
    to: dst.key,
    amount: params.amount,
    recipient,
    sender,
    usdcBalance: formatUnits(usdcBalance, 6),
    nativeBalanceSource: formatUnits(nativeSrc, 18),
    nativeBalanceDestination: formatUnits(nativeDst, 18),
    protocolFee: formatUnits(protocolFee, 6),
    amountReceived: formatUnits(amountUnits - protocolFee, 6),
    transferType: "standard",
    limits: {
      perTransfer: MAX_PER_TRANSFER,
      daily: MAX_DAILY,
      spentLast24h: await store.spentLast24h(src.mode),
    },
    warnings: [...warnings, ...limitWarnings],
    ok: warnings.length === 0,
  };
}

/**
 * Шаг 1–2: approve (если нужно) и сжигание. Возвращается сразу после
 * подтверждения burn — аттестация занимает минуты, блокировать агента нельзя.
 */
export async function start(params: {
  signer: Signer;
  from: string;
  to: string;
  amount: string;
  recipient?: string;
  idempotencyKey?: string;
  dryRun?: boolean;
}): Promise<Transfer> {
  const src = getChain(params.from);
  const dst = getChain(params.to);
  assertSameMode(src, dst);
  if (src.key === dst.key) throw new Error("Сети отправления и получения совпадают");

  // Идемпотентность: повторный вызов с тем же ключом не сжигает средства снова.
  if (params.idempotencyKey) {
    const existing = await store.byIdempotencyKey(params.idempotencyKey);
    if (existing) {
      await store.audit({
        action: "start.idempotent_hit",
        transferId: existing.id,
        detail: { idempotencyKey: params.idempotencyKey },
      });
      return existing;
    }
  }

  const amountNum = Number(params.amount);
  if (!(amountNum > 0)) throw new Error("Сумма должна быть больше нуля");
  await checkLimits(amountNum, src.mode);

  const sender = params.signer.address;
  const recipient = (params.recipient || sender) as `0x${string}`;
  const dryRun = params.dryRun ?? false;

  const transfer: Transfer = {
    id: randomUUID(),
    idempotencyKey: params.idempotencyKey,
    mode: src.mode,
    from: src.key,
    to: dst.key,
    amount: params.amount,
    recipient,
    sender,
    status: "planned",
    dryRun,
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  };
  await store.save(transfer);
  await store.audit({ action: "start", transferId: transfer.id, detail: { from: src.key, to: dst.key, amount: params.amount, dryRun } });

  if (dryRun) {
    const q = await quote(params);
    return store.patch(transfer.id, {
      status: "planned",
      error: q.warnings.length ? q.warnings.join("; ") : undefined,
    });
  }

  try {
    const amountUnits = parseUnits(params.amount, 6);
    const messenger = TOKEN_MESSENGER[src.mode];
    const srcPub = publicClientFor(src.chain);

    let maxFee = BigInt(0);
    try {
      maxFee = (await srcPub.readContract({
        address: messenger,
        abi: TOKEN_MESSENGER_ABI,
        functionName: "getMinFeeAmount",
        args: [amountUnits],
      })) as bigint;
    } catch {
      /* комиссия не поддерживается — остаётся 0 */
    }
    if (maxFee >= amountUnits) {
      throw new Error("Сумма слишком мала: комиссия протокола превышает её");
    }

    const allowance = (await srcPub.readContract({
      address: src.usdc,
      abi: ERC20_ABI,
      functionName: "allowance",
      args: [sender, messenger],
    })) as bigint;

    if (allowance < amountUnits) {
      await params.signer.send({
        chain: src.chain,
        address: src.usdc,
        abi: ERC20_ABI as never,
        functionName: "approve",
        args: [messenger, amountUnits],
      });
      await store.audit({ action: "approve", transferId: transfer.id });
    }

    const burnTx = await params.signer.send({
      chain: src.chain,
      address: messenger,
      abi: TOKEN_MESSENGER_ABI as never,
      functionName: "depositForBurn",
      args: [
        amountUnits,
        dst.domain,
        toBytes32(recipient),
        src.usdc,
        BYTES32_ZERO,
        maxFee,
        FINALITY_STANDARD,
      ],
    });

    await store.audit({ action: "burn", transferId: transfer.id, detail: { burnTx } });
    return store.patch(transfer.id, { status: "burned", burnTx });
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    await store.audit({ action: "start.failed", transferId: transfer.id, detail: { error: msg } });
    return store.patch(transfer.id, { status: "failed", error: msg });
  }
}

/**
 * Шаг 3–4: получить аттестацию и, если она готова, выпустить USDC.
 * Вызывается повторно — безопасно: mint выполняется только один раз.
 */
export async function poll(params: {
  signer: Signer;
  transferId: string;
  autoMint?: boolean;
}): Promise<Transfer & { hint?: string }> {
  const t = await store.get(params.transferId);
  if (!t) throw new Error(`Перевод ${params.transferId} не найден`);
  if (t.status === "minted") return { ...t, hint: "Перевод уже завершён" };
  if (t.dryRun) return { ...t, hint: "Это dry-run, транзакций не было" };
  if (!t.burnTx) return { ...t, hint: "Сжигание не выполнено, вызовите bridge_start" };

  const src = getChain(t.from);
  const dst = getChain(t.to);

  // 1. Аттестация
  let message = t.message as `0x${string}` | undefined;
  let attestation = t.attestation as `0x${string}` | undefined;

  if (!message || !attestation) {
    const res = await fetch(
      `${IRIS_HOST[t.mode]}/v2/messages/${src.domain}?transactionHash=${t.burnTx}`,
    );
    if (res.ok) {
      const data = (await res.json()) as any;
      const m = data?.messages?.[0];
      if (m?.status === "complete" && m.attestation && m.attestation !== "PENDING") {
        message = m.message;
        attestation = m.attestation;
        await store.patch(t.id, { status: "attested", message, attestation });
      }
    }
    if (!message || !attestation) {
      return {
        ...(await store.get(t.id))!,
        hint: "Аттестация ещё не готова. Standard transfer: обычно от нескольких минут до ~20. Повторите вызов позже.",
      };
    }
  }

  if (params.autoMint === false) {
    return { ...(await store.get(t.id))!, hint: "Аттестация готова, вызовите bridge_complete" };
  }

  // 2. Выпуск в целевой сети
  try {
    const mintTx = await params.signer.send({
      chain: dst.chain,
      address: MESSAGE_TRANSMITTER[t.mode],
      abi: MESSAGE_TRANSMITTER_ABI as never,
      functionName: "receiveMessage",
      args: [message, attestation],
    });
    await store.audit({ action: "mint", transferId: t.id, detail: { mintTx } });
    return { ...(await store.patch(t.id, { status: "minted", mintTx }))! };
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    // Уже выпущенное сообщение вызывает revert — это не ошибка перевода.
    if (/already|used nonce|nonce already/i.test(msg)) {
      return { ...(await store.patch(t.id, { status: "minted" }))!, hint: "Сообщение уже было выпущено ранее" };
    }
    await store.audit({ action: "mint.failed", transferId: t.id, detail: { error: msg } });
    return { ...(await store.patch(t.id, { error: msg }))!, hint: `Выпуск не удался: ${msg}` };
  }
}
