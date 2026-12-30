import type { SupportedChainConfig, TokenRegistry, UserPublicKeys } from '@anomaorg/anoma-app-sdk';
import type { Address } from 'viem';

export const BSC_CHAIN_ID = 56;
export const BSC_NETWORK = 'bsc';
export const BSC_RPC_URL = 'https://bsc-rpc.publicnode.com';
export const BSC_EXPLORER_URL = 'https://bscscan.com';

// Real official Binance-Peg USDC & Binance-Peg BSC-USD (USDT) on BNB Smart Chain (chainId 56).
// Note: Both tokens have 18 decimals on BSC Mainnet (unlike 6 decimals on Ethereum/Base).
export const BSC_USDC_ADDRESS: Address = '0x8AC76a51cc950d9822D68b83fE1Ad97B32Cd580d';
export const BSC_USDT_ADDRESS: Address = '0x55d398326f99059fF775485246999027B3197955';

// Canonical Permit2 contract on BNB Smart Chain & EVM chains
export const ANOMA_PERMIT2_ADDRESS: Address = '0x000000000022D473030F116dDEE9F6B43aC78BA3';

/**
 * AnomaPay's production contracts on BNB Smart Chain (protocol adapter 2.0.2).
 *
 * Source: the `production` entry for chain 56 in `crates/bindings/deployments.json` of
 * anoma/pa-evm, anoma/anomapay-erc20-forwarder and anoma/generic-call-forwarder.
 * Read back from the chain on 2026-12-29: all three have code, the adapter and its
 * proof verifier were not paused. `scripts/preflight.ts` repeats that check.
 */
export const BSC_ANOMA_PROTOCOL_ADAPTER: Address = '0x96F77C57a9fD3C3bD9fa249dEd3D81335BFD053b';
export const BSC_ANOMA_ERC20_FORWARDER: Address = '0x4902fDf89CaA9F5957892367FE6ef2fa65Daa607';
export const BSC_ANOMA_GENERIC_FORWARDER: Address = '0xd6809e7FEE86A353986ddDa268D081559B722Bcc';

/**
 * Identities of the zero-knowledge programs those contracts accept (hex, no 0x).
 *
 * Source: `ANOMAPAY_ERC20_CIRCUIT_ID` in anoma/anomapay-erc20-resource and `GENERIC_CALL_ID`
 * in anoma/generic-call-resource. The first one is also what recent payments on BNB Smart
 * Chain carry in their `ActionExecuted` event.
 */
export const ANOMA_BSC_TRANSFER_LOGIC_VK =
  'bcab4a348e091a47923a602d09d79077ff8a31f227355c9acdf628b6900db9f3';
export const ANOMA_BSC_GENERIC_CALL_VK =
  '3f3c5332e8a24ab34a30884f6761e1cb4eca8293f991e5a3a141b8e5a3ccf09f';

/** Where a person uses AnomaPay today. The older `/beta` address only shows a maintenance page. */
export const ANOMAPAY_APP_URL = 'https://anomapay.app/enter';

/**
 * The service behind AnomaPay's own web app: it makes the proof and sends the payment.
 *
 * Read on 30 December 2026: it answers without a key and accepts requests from other sites,
 * but Anoma's guide for developers still says to ask Heliax for access, and AnomaPay's terms
 * let it refuse some regions. We have not met such a refusal. If the service answers 451, this
 * project passes that on and does not work around it.
 * Set this to null and rebuild the page to switch "Pay from your wallet" off.
 */
export const ANOMAPAY_SERVICE_URL: string | null = 'https://pay.v2.prod.heliax.app';

/**
 * Public nodes that still return receipts for payments made days ago and answer browsers
 * (open CORS). `BSC_RPC_URL` refuses receipts older than a few hours.
 */
export const BSC_RECEIPT_RPC_URLS = [
  'https://bsc-dataseed.bnbchain.org',
  'https://bsc-dataseed1.defibit.io',
  'https://bsc-dataseed1.ninicoin.io',
] as const;

// Cryptographic domain separators
export const PRE_AUDIT_COMMITMENT_DOMAIN = 'SHIPBASTION_ANOMAPAY_PREAUDIT_V1';
export const ATTESTATION_DOMAIN = 'SHIPBASTION_ANOMAPAY_ATTESTATION_V1';
export const INVOICE_SCHEMA_VERSION = '1.0.0';

// Live ShipBastion x402 Security API catalog
export const SHIPBASTION_API_ORIGIN = 'https://api.shipbastion.com';

export const SHIPBASTION_SECURITY_ENDPOINTS = {
  evmContractBytecodeRisk: {
    path: '/v1/security/evm-contract-bytecode-risk',
    priceUsd: 0.08,
    description:
      'Live multi-chain RPC EIP-1967/1822/1167 proxy inspection, PUSH-aware opcode disassembly, owner/paused state & Sourcify v2 check',
  },
  bytecodeScan: {
    path: '/v1/security/bytecode-scan',
    priceUsd: 0.03,
    description:
      'PUSH-aware EVM bytecode scanner flagging SELFDESTRUCT, DELEGATECALL, tx.origin & privileged trap selectors',
  },
  vibeshieldAudit: {
    path: '/v1/security/vibeshield-audit',
    priceUsd: 0.06,
    description:
      'Passive web domain security posture audit (HSTS, CSP, CORS reflection, cookies, exposed .env/.git/secrets)',
  },
  ofacSanctionsWalletScreen: {
    path: '/v1/security/ofac-sanctions-wallet-screen',
    priceUsd: 0.05,
    description:
      'US Treasury OFAC SDN digital-currency mirror + GoPlus illicit-activity screening for counterparty compliance',
  },
  controlPlane: {
    path: '/v1/security/control-plane',
    priceUsd: 0.04,
    description:
      'Live EVM EIP-1967/ZeppelinOS proxy, Gnosis Safe multisig, Timelock & custody risk auditor',
  },
} as const;

export type SupportedSymbol = 'USDC' | 'USDT';

export const BSC_TOKENS: Record<SupportedSymbol, TokenRegistry> = {
  USDC: {
    address: BSC_USDC_ADDRESS,
    decimals: 18,
    name: 'Binance-Peg USD Coin',
    symbol: 'USDC',
    network: BSC_NETWORK,
    feeEnabled: true,
  },
  USDT: {
    address: BSC_USDT_ADDRESS,
    decimals: 18,
    name: 'Binance-Peg BSC-USD (USDT)',
    symbol: 'USDT',
    network: BSC_NETWORK,
    feeEnabled: true,
  },
};

/**
 * Chain settings for building payments offline.
 *
 * The contract addresses are the live ones. The fees are zero because AnomaPay's service sets
 * them; `src/backend.ts` reads the real fees and fee account before a payment can be sent.
 */
export function buildBscChainConfig(
  feePublicKeys: UserPublicKeys,
  overrides: Partial<SupportedChainConfig> = {}
): SupportedChainConfig {
  return {
    chainId: BSC_CHAIN_ID,
    enabled: true,
    testnet: false,
    protocolAdapterAddress: BSC_ANOMA_PROTOCOL_ADAPTER,
    transferLogicVerifyingKey: ANOMA_BSC_TRANSFER_LOGIC_VK,
    forwarderAddress: BSC_ANOMA_ERC20_FORWARDER,
    percentageFee: 0,
    baseFee: 0,
    resourceFee: 0,
    genericCallForwarderAddress: BSC_ANOMA_GENERIC_FORWARDER,
    genericCallLogicVerifyingKey: ANOMA_BSC_GENERIC_CALL_VK,
    network: BSC_NETWORK,
    networkName: 'BNB Smart Chain Mainnet',
    tokens: [BSC_TOKENS.USDC, BSC_TOKENS.USDT],
    feePublicKeys,
    explorerUrl: BSC_EXPLORER_URL,
    explorerName: 'BscScan',
    ...overrides,
  };
}
