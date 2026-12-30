# Private Invoice

**Get paid into your own AnomaPay account, then check on BNB Chain that the payment really was private.** You send an invoice link. Your client pays USDC or USDT to that account: with one button in [AnomaPay](https://anomapay.app/)'s own app or, for up to 5 USDC or USDT, straight from an ordinary wallet (beta). This site never holds the money.

### [Open the live demo](https://zcoldwater.github.io/shipbastion-anomapay-bsc/) and press **Check a real private payment now**

The page reads a stranger's payment from BNB Chain while you watch. No sign-up, no wallet, no real money: the payment you can make in the demo is practice. Built for the BNB Privacy Hackathon, AnomaPay track.

[Watch the two-minute video](media/private-invoice-demo.mp4) (captions, no sound).

| What anyone sees after an ordinary transfer | What anyone sees after an AnomaPay payment |
|---|---|
| ![Invoice with both wallet addresses and the amount of 1,200 USDC readable](images/ordinary-transfer.png) | ![The same invoice with sender, receiver, work and amount blacked out](images/with-anomapay.png) |

## The problem

An ordinary payment on BNB Chain shows everyone both wallets and the amount. A client who pays a freelancer once can look up that wallet and see what every other client pays.

AnomaPay hides this, but only while the money stays inside it. If your client sends it out to an ordinary wallet instead, anyone can see that wallet and the amount. So it helps to check which kind of payment you got.

## Try it in one minute

1. Press **Check a real private payment now**. The page looks up a payment a stranger made on 28 December 2026 and says what the public can see of it. That took 1.2 to 1.6 seconds in 12 runs on 30 December 2026.
2. Beside it, switch the same invoice between **AnomaPay** and **an ordinary transfer**.
3. Press **Pay this example in practice**, **Open it as the client**, then **Pay 1,200.00 USDC privately**.
4. Pick a person to see their copy: the freelancer, the client, anyone online, AnomaPay or the accountant.
5. Under **Accountant**, open the receipt. If someone changes the amount in it, the page says so.

The same check runs from the command line, in a copy of the code:

```bash
npm ci && npm run build
node --experimental-strip-types scripts/record-live-proof.ts --check 0x79385c62cbe04e6d722fae0d48f439e225ce64cb6d98493e899ae388561dfe11
```

It should say `Private payment confirmed in block 142012152`.

## Why use this

- **It bills to your own AnomaPay account.** Paste your AnomaPay address into the invoice. There is no new wallet or key to look after. Check [which AnomaPay account you need](#what-is-not-private) before you bill real clients.
- **Your client presses one button.** AnomaPay opens with the account, the currency and the amount filled in.
- **A client without an AnomaPay account can still pay you.** Up to 5 USDC or USDT, straight from an ordinary wallet. This is new and in beta; see below.
- **It checks the payment afterwards.** The page reads BNB Chain and says whether a payment was private, moved money in or out of AnomaPay in public, or had nothing to do with AnomaPay.

## Three ways to pay an invoice

| | What the client does | What the public sees | Can this page show that the invoice was paid? |
|---|---|---|---|
| In AnomaPay | Presses one button, then confirms in AnomaPay's app | That some private payment happened | No. A private payment hides that, so look in AnomaPay |
| From a wallet (beta, up to 5) | Allows the exact amount, then confirms | The client's wallet and the amount, not who was paid | Yes, from the receipt link |
| Practice | Presses one button | Nothing: no money moves | Only that the receipt was not edited |

**Pay from your wallet (beta).** Before anything is signed, the page shows the amount, AnomaPay's fee and what stays public. The contracts are pinned in [`src/constants.ts`](src/constants.ts), the approval is for the exact amount, and the signature covers the whole payment and expires after half an hour.

![The wallet panel: from, amount 3.25 USDC, fee 0.00 USDC, the public will see your wallet and the amount, the public won't see that it went to Sample Studio](images/pay-from-wallet.png)

**This invoice was paid.** The receipt of a wallet payment carries its payment code. The page finds that code in the transaction and refuses the receipt if the amount, the currency, the account, the invoice number or the transaction is another one.

![A receipt page saying: This invoice was paid, 3.25 USDC reached the account on this receipt](images/receipt-paid.png)

Both pictures come from our tests, with test money on a local copy of BNB Chain. **Nobody has paid real money through this button yet.** To see the panel, make an invoice of 5 USDC or less with your own AnomaPay address. To run the tests: `npm ci && npm test`.

## How it uses AnomaPay

- **Practice payment.** AnomaPay's own SDK runs in your browser. It creates the accounts, builds the payment and the change, and signs them, and the finished payment is checked again from its raw form. The Pay button runs the same code a real payment would (`src/payment.ts`), connected to a demo service (`src/backend.ts`) that sends nothing.
- **Payment in AnomaPay's app.** From your address the page writes AnomaPay's own request link ([`src/requestLink.ts`](src/requestLink.ts)). The format is not documented: we read it from AnomaPay's public web app and tried it there on 30 December 2026 with a made-up account. The copy steps are still there in case it changes.
- **Payment from a wallet.** The SDK builds a payment with one public input, the client's wallet, and one private output, the freelancer's account ([`src/walletPayment.ts`](src/walletPayment.ts)). AnomaPay's service makes the proof and sends the transaction.
- **Check on BNB Chain.** The page reads AnomaPay's contract events in a transaction. It tells a private payment from a deposit or withdrawal, which are public.
- **Receipt.** The page recomputes the payment code from the amount, the currency and the account that was paid ([`src/paymentReceipt.ts`](src/paymentReceipt.ts)).

## What is real and what is not

| Part | Status |
|---|---|
| Accounts, payment, signature and checks in the demo | Real AnomaPay SDK, running in your browser |
| Contract addresses | AnomaPay's production contracts on BNB Chain. `npm run preflight` checks them live |
| Checking a payment on BNB Chain | Live. Tried on 20 real AnomaPay transactions of 27 and 28 December 2026: 2 private payments, 9 deposits, 7 withdrawals and 2 of another kind |
| Money in the demo | Practice only. Nothing is sent, no zero-knowledge proof is made, no transaction exists |
| Fee and progress in the demo | Made up by the demo service. The page says so |
| Our own payment on BNB Chain | None yet. If we make one, the demo's footer links to it |
| Paying from a wallet on our page | Beta, never used with real money. Tested against the real code of Permit2, AnomaPay's token contract, USDC and USDT in a local copy of BNB Chain. AnomaPay's service is a stand-in there, so the proof itself is not tested |
| AnomaPay's service, which that button needs | On 30 December 2026 it answered our page's requests without a key, read a payment we built with throwaway keys and named a fee of 0. We did not ask it to send one. Anoma's guide still tells developers to [ask Heliax for access](https://docs.anoma.net/build-simple-app), and AnomaPay's terms let it refuse some regions. If it does, the page says so and does not work around it |
| Sending from a private balance with our code (`src/payment.ts`) | Runs in the demo with the demo service, and in the tests with a mock service. Never yet with the live one |

## What is not private

- **Moving money in or out of AnomaPay.** Anyone can see that wallet and that amount. Paying an invoice straight from a wallet counts too: the public sees who paid and how much, but not who was paid.
- **Large amounts.** On 29 December 2026 the private pool on BNB Chain held about 1,450 USDC and 1,840 USDT, so a big deposit or withdrawal stands out.
- **AnomaPay's service.** It sees the accounts and the amount while it makes the proof. It cannot take the money. See [AnomaPay's trust model](https://docs.anoma.net/anoma-pay-trust-model).
- **The invoice link.** Anyone who has it can read the invoice.

**Before you bill real clients:** the terms of AnomaPay's app, as we read them in December 2026, allow personal use only, and that covers its service too. AnomaPay also offers a separate [business account](https://anomapay.app/business). Check which one applies to you.

## Run it yourself

You need Node.js 22 or newer.

```bash
npm ci
npm test              # payments, wallet payments on a local copy of BNB Chain, receipts, chain reader, site
npm run preflight     # asks BNB Chain whether AnomaPay is ready right now, no wallet needed
npm run demo:send     # walks one split payment through the sending path, in demo mode

npm run web:install
npm --prefix web run dev    # the page, locally
npm run build:site          # rebuilds docs/, which GitHub Pages serves
```

## What is in here

| Folder | Contents |
|---|---|
| `web/` | The page (React and Vite) |
| `src/` | TypeScript library: build, check, price and send a payment, from a private balance or a wallet, split it between up to 16 people, read a transaction back from BNB Chain |
| `test/`, `e2e/` | Tests. The browser test in `e2e/` also needs Playwright |
| `scripts/` | Live check, command-line demos, guide for one small real payment |
| `docs/` | The built page. Do not edit by hand |
| `media/` | The demo video, pictures, and the scripts that record them from the built page |

The library also holds an earlier idea: a sealed note that lets a team prove after launch which contract an auditor was paid to check, without naming it before (`npm run demo`). It uses made-up people and a simple bytecode scan, which is not a security audit. Without a scan the note says `REVIEW_REQUIRED` and gives no grade.

## Credits

Code, tests and text were written with AI tools (Claude), directed by a human owner. Made by [ShipBastion](https://shipbastion.com). Not affiliated with Anoma or BNB Chain.

[MIT licence](LICENSE). The AnomaPay SDK and other packages keep their own licences, listed in [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).
