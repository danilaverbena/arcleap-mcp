import {
  mainnet,
  base,
  arbitrum,
  optimism,
  polygon,
  avalanche,
  sepolia,
  baseSepolia,
  arbitrumSepolia,
  optimismSepolia,
  polygonAmoy,
  avalancheFuji,
} from "viem/chains";
import { defineChain, type Chain } from "viem";

/**
 * Конфигурация CCTP V2. Значения сверены с документацией Circle:
 *  контракты — developers.circle.com/cctp/references/contract-addresses
 *  домены    — developers.circle.com/cctp/concepts/supported-chains-and-domains
 *  USDC      — developers.circle.com/stablecoins/usdc-contract-addresses
 *
 * Домен 26 (Arc) существует ТОЛЬКО в тестовой сети. В mainnet его нет:
 * перевод туда сжёг бы USDC без возможности выпуска.
 */

export type NetworkMode = "mainnet" | "testnet";

export const arcTestnet = defineChain({
  id: 5042002,
  name: "Arc Testnet",
  nativeCurrency: { name: "USDC", symbol: "USDC", decimals: 18 },
  rpcUrls: { default: { http: ["https://rpc.testnet.arc.io"] } },
  blockExplorers: {
    default: { name: "ArcScan", url: "https://testnet.arcscan.app" },
  },
  testnet: true,
});

export interface ChainEntry {
  key: string;
  name: string;
  chain: Chain;
  domain: number;
  usdc: `0x${string}`;
  mode: NetworkMode;
}

export const CHAINS: ChainEntry[] = [
  // ---- mainnet ----
  { key: "ethereum", name: "Ethereum", chain: mainnet, domain: 0, usdc: "0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48", mode: "mainnet" },
  { key: "avalanche", name: "Avalanche", chain: avalanche, domain: 1, usdc: "0xB97EF9Ef8734C71904D8002F8b6Bc66Dd9c48a6E", mode: "mainnet" },
  { key: "optimism", name: "OP Mainnet", chain: optimism, domain: 2, usdc: "0x0b2C639c533813f4Aa9D7837CAf62653d097Ff85", mode: "mainnet" },
  { key: "arbitrum", name: "Arbitrum", chain: arbitrum, domain: 3, usdc: "0xaf88d065e77c8cC2239327C5EDb3A432268e5831", mode: "mainnet" },
  { key: "base", name: "Base", chain: base, domain: 6, usdc: "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913", mode: "mainnet" },
  { key: "polygon", name: "Polygon PoS", chain: polygon, domain: 7, usdc: "0x3c499c542cEF5E3811e1192ce70d8cC03d5c3359", mode: "mainnet" },
  // ---- testnet ----
  { key: "ethereum-sepolia", name: "Ethereum Sepolia", chain: sepolia, domain: 0, usdc: "0x1c7D4B196Cb0C7B01d743Fbc6116a902379C7238", mode: "testnet" },
  { key: "avalanche-fuji", name: "Avalanche Fuji", chain: avalancheFuji, domain: 1, usdc: "0x5425890298aed601595a70AB815c96711a31Bc65", mode: "testnet" },
  { key: "optimism-sepolia", name: "OP Sepolia", chain: optimismSepolia, domain: 2, usdc: "0x5fd84259d66Cd46123540766Be93DFE6D43130D7", mode: "testnet" },
  { key: "arbitrum-sepolia", name: "Arbitrum Sepolia", chain: arbitrumSepolia, domain: 3, usdc: "0x75faf114eafb1BDbe2F0316DF893fd58CE46AA4d", mode: "testnet" },
  { key: "base-sepolia", name: "Base Sepolia", chain: baseSepolia, domain: 6, usdc: "0x036CbD53842c5426634e7929541eC2318f3dCF7e", mode: "testnet" },
  { key: "polygon-amoy", name: "Polygon Amoy", chain: polygonAmoy, domain: 7, usdc: "0x41E94Eb019C0762f9Bfcf9Fb1E58725BfB0e7582", mode: "testnet" },
  { key: "arc-testnet", name: "Arc Testnet", chain: arcTestnet, domain: 26, usdc: "0x3600000000000000000000000000000000000000", mode: "testnet" },
];

export const getChain = (key: string): ChainEntry => {
  const c = CHAINS.find((x) => x.key === key.toLowerCase());
  if (!c) {
    throw new Error(
      `Неизвестная сеть "${key}". Доступны: ${CHAINS.map((x) => x.key).join(", ")}`,
    );
  }
  return c;
};

export const TOKEN_MESSENGER: Record<NetworkMode, `0x${string}`> = {
  mainnet: "0x28b5a0e9C621a5BadaA536219b3a228C8168cf5d",
  testnet: "0x8FE6B999Dc680CcFDD5Bf7EB0974218be2542DAA",
};

export const MESSAGE_TRANSMITTER: Record<NetworkMode, `0x${string}`> = {
  mainnet: "0x81D40F21F12A8F0E3252Bccb954D722d4c464B64",
  testnet: "0xE737e5cEBEEBa77EFE34D4aa090756590b1CE275",
};

export const IRIS_HOST: Record<NetworkMode, string> = {
  mainnet: "https://iris-api.circle.com",
  testnet: "https://iris-api-sandbox.circle.com",
};

/** 1000 = Fast Transfer, 2000 = Standard (finalized). */
export const FINALITY_STANDARD = 2000;

export const BYTES32_ZERO =
  "0x0000000000000000000000000000000000000000000000000000000000000000" as `0x${string}`;

export const toBytes32 = (addr: string): `0x${string}` =>
  `0x${addr.toLowerCase().slice(2).padStart(64, "0")}` as `0x${string}`;

export const ERC20_ABI = [
  { type: "function", name: "approve", inputs: [{ name: "spender", type: "address" }, { name: "amount", type: "uint256" }], outputs: [{ name: "", type: "bool" }], stateMutability: "nonpayable" },
  { type: "function", name: "allowance", inputs: [{ name: "owner", type: "address" }, { name: "spender", type: "address" }], outputs: [{ name: "", type: "uint256" }], stateMutability: "view" },
  { type: "function", name: "balanceOf", inputs: [{ name: "account", type: "address" }], outputs: [{ name: "", type: "uint256" }], stateMutability: "view" },
] as const;

/** ВАЖНО: destinationCaller — bytes32, не address. */
export const TOKEN_MESSENGER_ABI = [
  {
    type: "function",
    name: "depositForBurn",
    inputs: [
      { name: "amount", type: "uint256" },
      { name: "destinationDomain", type: "uint32" },
      { name: "mintRecipient", type: "bytes32" },
      { name: "burnToken", type: "address" },
      { name: "destinationCaller", type: "bytes32" },
      { name: "maxFee", type: "uint256" },
      { name: "minFinalityThreshold", type: "uint32" },
    ],
    outputs: [],
    stateMutability: "nonpayable",
  },
  { type: "function", name: "getMinFeeAmount", inputs: [{ name: "amount", type: "uint256" }], outputs: [{ name: "", type: "uint256" }], stateMutability: "view" },
] as const;

export const MESSAGE_TRANSMITTER_ABI = [
  {
    type: "function",
    name: "receiveMessage",
    inputs: [
      { name: "message", type: "bytes" },
      { name: "attestation", type: "bytes" },
    ],
    outputs: [],
    stateMutability: "nonpayable",
  },
] as const;
