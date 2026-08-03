import {
  createPublicClient,
  createWalletClient,
  encodeFunctionData,
  http,
  type Abi,
  type Chain,
  type PublicClient,
} from "viem";
import { privateKeyToAccount } from "viem/accounts";

/**
 * Абстракция подписанта. Агент никогда не видит приватный ключ: он живёт
 * либо в переменной окружения этого процесса, либо вообще на стороне Circle.
 */
export interface Signer {
  kind: "privateKey" | "circle";
  address: `0x${string}`;
  /** Отправляет вызов контракта и ждёт подтверждения. Возвращает хэш. */
  send(params: {
    chain: Chain;
    address: `0x${string}`;
    abi: Abi;
    functionName: string;
    args: readonly unknown[];
  }): Promise<`0x${string}`>;
}

export function publicClientFor(chain: Chain, rpcOverride?: string): PublicClient {
  return createPublicClient({
    chain,
    transport: http(rpcOverride || undefined),
  }) as PublicClient;
}

/* ---------- 1. Локальный приватный ключ ---------- */

export function createPrivateKeySigner(privateKey: string): Signer {
  const account = privateKeyToAccount(
    (privateKey.startsWith("0x") ? privateKey : `0x${privateKey}`) as `0x${string}`,
  );

  return {
    kind: "privateKey",
    address: account.address,
    async send({ chain, address, abi, functionName, args }) {
      const wallet = createWalletClient({ account, chain, transport: http() });
      const pub = publicClientFor(chain);
      const { request } = await pub.simulateContract({
        account,
        address,
        abi,
        functionName,
        args,
      });
      const hash = await wallet.writeContract(request);
      const receipt = await pub.waitForTransactionReceipt({ hash });
      if (receipt.status !== "success") {
        throw new Error(`Транзакция ${hash} отклонена сетью`);
      }
      return hash;
    },
  };
}

/* ---------- 2. Circle Developer-Controlled Wallets ---------- */

/**
 * Подпись выполняется на стороне Circle: у агента нет ни ключа, ни seed-фразы,
 * а к кошельку можно применить политики Circle (лимиты, allowlist, аудит).
 */
export async function createCircleSigner(opts: {
  apiKey: string;
  entitySecret: string;
  walletId: string;
  address: `0x${string}`;
}): Promise<Signer> {
  let client: any;
  try {
    const mod = await import("@circle-fin/developer-controlled-wallets");
    client = mod.initiateDeveloperControlledWalletsClient({
      apiKey: opts.apiKey,
      entitySecret: opts.entitySecret,
    });
  } catch {
    throw new Error(
      "Не установлен пакет @circle-fin/developer-controlled-wallets. " +
        "Выполните: npm install @circle-fin/developer-controlled-wallets",
    );
  }

  return {
    kind: "circle",
    address: opts.address,
    async send({ address, abi, functionName, args }) {
      // Circle принимает уже закодированный calldata — так не зависим от
      // различий в формате сигнатур на их стороне.
      const callData = encodeFunctionData({ abi, functionName, args } as never);

      const res = await client.createContractExecutionTransaction({
        walletId: opts.walletId,
        contractAddress: address,
        callData,
        fee: { type: "level", config: { feeLevel: "MEDIUM" } },
      });

      const id = res?.data?.id;
      if (!id) throw new Error("Circle не вернул идентификатор транзакции");

      // Ждём, пока Circle подпишет и отправит транзакцию в сеть.
      const deadline = Date.now() + 5 * 60 * 1000;
      while (Date.now() < deadline) {
        const info = await client.getTransaction({ id });
        const tx = info?.data?.transaction;
        if (tx?.txHash) return tx.txHash as `0x${string}`;
        if (tx?.state === "FAILED" || tx?.state === "CANCELLED") {
          throw new Error(
            `Circle отклонил транзакцию: ${tx?.errorReason || tx?.state}`,
          );
        }
        await new Promise((r) => setTimeout(r, 3000));
      }
      throw new Error("Circle не отправил транзакцию за 5 минут");
    },
  };
}

/* ---------- Выбор подписанта из окружения ---------- */

export async function signerFromEnv(): Promise<Signer> {
  const mode = (process.env.ARCLEAP_SIGNER || "").toLowerCase();

  if (mode === "circle" || (!mode && process.env.CIRCLE_API_KEY)) {
    const { CIRCLE_API_KEY, CIRCLE_ENTITY_SECRET, CIRCLE_WALLET_ID, CIRCLE_WALLET_ADDRESS } =
      process.env;
    if (!CIRCLE_API_KEY || !CIRCLE_ENTITY_SECRET || !CIRCLE_WALLET_ID || !CIRCLE_WALLET_ADDRESS) {
      throw new Error(
        "Для режима circle нужны CIRCLE_API_KEY, CIRCLE_ENTITY_SECRET, CIRCLE_WALLET_ID, CIRCLE_WALLET_ADDRESS",
      );
    }
    return createCircleSigner({
      apiKey: CIRCLE_API_KEY,
      entitySecret: CIRCLE_ENTITY_SECRET,
      walletId: CIRCLE_WALLET_ID,
      address: CIRCLE_WALLET_ADDRESS as `0x${string}`,
    });
  }

  const pk = process.env.ARCLEAP_PRIVATE_KEY;
  if (!pk) {
    throw new Error(
      "Не задан подписант. Укажите ARCLEAP_PRIVATE_KEY либо переменные CIRCLE_* (см. README).",
    );
  }
  return createPrivateKeySigner(pk);
}
