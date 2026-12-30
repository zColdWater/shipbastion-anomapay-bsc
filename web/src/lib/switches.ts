declare const __PAY_FROM_WALLET__: boolean;

/**
 * "Pay from your wallet" is off on the published page. It would move real money, it has never carried a real
 * payment, and we have not asked AnomaPay's makers whether this page may use their service for it.
 *
 * `npm run build:site` leaves its code out of the page, so no link can bring it back. The browser tests build
 * a copy that has it: PAY_FROM_WALLET=on npm --prefix web run build -- --outDir SOMEWHERE
 */
export const PAY_FROM_WALLET: boolean = __PAY_FROM_WALLET__;
