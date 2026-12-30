# One small private payment on BNB Smart Chain

For the project owner. It takes about 15 minutes of work, with a wait of a few hours in the middle. It moves about 3 USDT from one AnomaPay account of yours to another one of yours. At the end the page links to that payment.

You need a computer browser, a wallet with **3 USDT (BEP-20)** and about **0.001 BNB** for network fees. A wallet that has never been linked to your name is best, because step 3 is public.

Nobody but you does steps 2 to 4. Never paste a recovery phrase, passkey or backup file into a chat, a form or this project.

## 1. Check that AnomaPay is running

```sh
npm install
npm run build
node --experimental-strip-types scripts/preflight.ts
```

Go on only if the last line starts with `Ready`. The check reads public chain data; it costs nothing.

## 2. Open two AnomaPay accounts

Open <https://anomapay.app/enter>. Sign up with a wallet or a passkey: account **A** in your normal browser profile, account **B** in a second profile with a different wallet or passkey. A lost passkey can mean a lost balance, so take the app's offer to add a second way in. Copy the "AnomaPay Address" of account B.

Stop here if the app says it is not available where you are. Do not use a VPN to get past that.

## 3. Deposit 3 USDT into account A

In account A choose Deposit, then USDT on BNB Chain, and enter **3 USDT**. The first time, the wallet also asks for a token allowance to Permit2. Look at the amount it shows and lower it to 3 USDT if it is larger.

This step is public: BscScan shows your wallet and the amount. **Do not publish this transaction's hash.**

Then wait a few hours, better overnight. Few payments run on this chain, so a deposit minutes before the payment would let anyone guess that both are yours.

## 4. Send 1 USDT privately from A to B

Choose Send, paste B's address and enter **1 USDT**. The screen must say "You are sending within AnomaPay. Transactions are shielded". Read the fee and press "Confirm and Send" if it is under 1 USDT. The success page shows the hash under "Execution Confirmation"; copy it, or the "View on Explorer" link.

If it seems stuck, do not send again. Wait ten minutes and check the balance of both accounts first.

## 5. Put it on the page

```sh
node --experimental-strip-types scripts/record-live-proof.ts PASTE_HASH_OR_LINK
npm run build:site
```

The first command looks the hash up on BNB Smart Chain and saves it in `src/liveProof.ts` only if it is a finished private payment. It refuses a deposit or withdrawal, so a mix-up cannot publish your wallet. The second command rebuilds the page, whose footer then shows "See our own private payment on BNB Chain".

To undo it, run `node --experimental-strip-types scripts/record-live-proof.ts --clear` and rebuild.

---

## What this payment proves, and what it does not

The hash proves that a private AnomaPay payment settled on BNB Smart Chain. Because it is private, it does not show who made it. For the submission video, record account A's success page with the same hash on it, and cover the balance and addresses.

The payment is made in AnomaPay's own app, not by this project's code. The submission should say so.

This project's code can prepare, sign, price and send the same kind of payment (`src/backend.ts`, `src/payment.ts`), but that path has only run against the demo service on the page and a mock service in the tests. Anoma's guide says outside apps get access to the proving service from Heliax. On 30 December 2026 the service AnomaPay's own app uses (`ANOMAPAY_SERVICE_URL` in `src/constants.ts`) answered our requests for its settings and a fee without a key. We have not asked it to send a payment, and the published page does not call it. Ask Heliax first, then connect it like this and start with 1 USDT:

```ts
const backend = createHttpBackend({ baseUrl: ANOMAPAY_SERVICE_URL });
const notes = await fetchSpendableNotes(createHttpIndexer({ baseUrl: indexerFromHeliax }), keyring);
const payment = await preparePayment({ backend, keyring, notes, symbol: 'USDT', recipients });
// Show payment.totalRaw to the person, then:
await submitPayment({ backend, payment, confirmedTotalRaw: payment.totalRaw });
```

Live payments above 5 tokens are refused unless the caller raises the limit.

## Who sees what

| | Public on BscScan | AnomaPay's service |
| --- | --- | --- |
| Deposit and withdrawal | Wallet and amount | Wallet and amount |
| Private payment | That a payment happened, and how many notes it used and made | Amounts and account keys needed to make the proof |

AnomaPay's terms (read 28 December 2026) allow personal use only. A payment between your own accounts fits that; charging customers through the app does not. AnomaPay offers a separate [business account](https://anomapay.app/business) for that.
