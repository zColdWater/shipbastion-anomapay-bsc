import { readFile } from 'node:fs/promises';
import { ANOMA_BSC_TRANSFER_LOGIC_VK } from './constants.js';
import { ensureAnomaWasm } from './anomaArm.js';

let shimInstalled = false;

/**
 * Node.js 22+ `fetch` does not support `file://` URLs natively.
 * Matches `@anomaorg/anoma-app-sdk`'s official test setup (`src/tests/setup.ts`)
 * so `initSdk()` loads `@anomaorg/arm-bindings`'s real Rust-WASM binary from disk.
 */
export function installNodeWasmFetchShim(): void {
  if (shimInstalled) return;
  const realFetch = globalThis.fetch;
  globalThis.fetch = (async (
    input: Parameters<typeof fetch>[0],
    init?: RequestInit
  ) => {
    const url = input instanceof URL ? input : new URL(String(input));
    if (url.protocol !== 'file:') return realFetch(input, init);
    return new Response(await readFile(url), {
      headers: { 'content-type': 'application/wasm' },
    });
  }) as typeof fetch;
  shimInstalled = true;
}

export async function initAnomaArmNode(
  transferLogicVk: string = ANOMA_BSC_TRANSFER_LOGIC_VK
): Promise<{ readyMs: number }> {
  installNodeWasmFetchShim();
  return ensureAnomaWasm(transferLogicVk);
}

export * from './index.js';
