# Private Invoice

**Get paid into your own AnomaPay account, then check on BNB Chain that the payment really was private.** You send an invoice link. Your client pays USDC or USDT in [AnomaPay](https://anomapay.app/)'s own app, so this site never touches the money.

### [Open the live demo](https://zcoldwater.github.io/shipbastion-anomapay-bsc/)

No sign-up, no wallet, no real money: the demo payment is practice. Built for the BNB Privacy Hackathon, AnomaPay track.

[Watch the two-minute video](media/private-invoice-demo.mp4) (captions, no sound).

| What anyone sees after an ordinary transfer | What anyone sees after an AnomaPay payment |
|---|---|
| ![Invoice with both wallet addresses and the amount of 1,200 USDC readable](images/ordinary-transfer.png) | ![The same invoice with sender, receiver, work and amount blacked out](images/with-anomapay.png) |

## The problem

An ordinary payment on BNB Chain shows everyone both wallets and the amount. A client who pays a freelancer once can look up that wallet and see what every other client pays.

AnomaPay hides this, but only while the money stays inside it. If your client sends it out to an ordinary wallet instead, anyone can see that wallet and the amount. So it helps to check which kind of payment you got.

## Why use this

- **It bills to your own AnomaPay account.** Paste your AnomaPay request link or address into the invoice and your client pays that account. There is no new wallet or key to look after. Check [which AnomaPay account you need](#what-is-not-private) before you bill real clients.
- **It checks the payment afterwards.** Mark the invoice as paid and paste the transaction code. The page reads BNB Chain and says whether the payment was private, a public deposit or withdrawal, or nothing to do with AnomaPay. Then it warns you if the payment is older than the invoice.

The check can't tell you who paid, how much, or for which invoice, because a private payment hides that. Look in AnomaPay to see that the money arrived.

## Try it in one minute

1. Press **Fill in an example**, then **Create invoice**.
2. Press **Open it as the client**, then **Pay 1,200.00 USDC privately**.
3. Pick a person to see their copy of the invoice: the freelancer, the client, anyone online, AnomaPay or the accountant.
4. Under **Accountant**, open the receipt. If someone changes the amount in it, the page says so.

**Then try the check**, with a private payment a stranger made on 28 December 2026:

1. Start a new invoice and press **Fill in an example**. Choose **My AnomaPay account** and type `https://anomapay.app/` as the request link.
2. Press **Create invoice**, **See what your client sees**, then **I've paid it**.
3. Paste `0x79385c62cbe04e6d722fae0d48f439e225ce64cb6d98493e899ae388561dfe11` and press **Check**.

The page first says **This payment is private**, with its block number and what it saw there. Then it warns **It can't be the payment for this invoice**, because a stranger made it before your invoice existed.

The same check runs from the command line, in a copy of the code:

```bash
npm ci && npm run build
node --experimental-strip-types scripts/record-live-proof.ts --check 0x79385c62cbe04e6d722fae0d48f439e225ce64cb6d98493e899ae388561dfe11
```

It should say `Private payment confirmed in block 142012152`.

## How it uses AnomaPay

- **Practice payment.** AnomaPay's own SDK runs in your browser. It creates the accounts, builds the payment and the change, and signs them, and the finished payment is checked again from its raw form. The Pay button runs the same code a real payment would (`src/payment.ts`), connected to a demo service (`src/backend.ts`) that sends nothing.
- **Real payment.** Choose **My AnomaPay account** and paste your request link or address. Your client pays inside AnomaPay's app, so this site never touches the money.
- **Check on BNB Chain.** After a real payment, paste its transaction code and the page reads AnomaPay's contract events. It tells a private payment from a deposit or withdrawal, which are public.
- **Receipt.** The page recomputes the payment code from the amount, the currency and the account that was paid.

## What is real and what is not

| Part | Status |
|---|---|
| Accounts, payment, signature and checks in the demo | Real AnomaPay SDK, running in your browser |
| Contract addresses | AnomaPay's production contracts on BNB Chain. `npm run preflight` checks them live |
| Checking a payment on BNB Chain | Live. Tried on 20 real AnomaPay transactions of 27 and 28 December 2026: 2 private payments, 9 deposits, 7 withdrawals and 2 of another kind |
| Money in the demo | Practice only. Nothing is sent, no zero-knowledge proof is made, no transaction exists |
| Fee and progress in the demo | Made up by the demo service. The page says so |
| Our own payment on BNB Chain | None yet. If we make one, the demo's footer links to it |
| Sending a payment from our code (`src/payment.ts`) | Runs in the demo with the demo service, and in the tests with a mock service. Never yet with the live one, which needs access from AnomaPay's operator |

## What is not private

- **Moving money in or out of AnomaPay.** Anyone can see that wallet and that amount.
- **Large amounts.** On 29 December 2026 the private pool on BNB Chain held about 1,450 USDC and 1,840 USDT, so a big deposit or withdrawal stands out.
- **AnomaPay's service.** It sees the accounts and the amount while it makes the proof. It cannot take the money. See [AnomaPay's trust model](https://docs.anoma.net/anoma-pay-trust-model).
- **The invoice link.** Anyone who has it can read the invoice.

**Before you bill real clients:** the terms of AnomaPay's app, as we read them in December 2026, allow personal use only. AnomaPay also offers a separate [business account](https://anomapay.app/business). Check which one applies to you.

## Run it yourself

You need Node.js 22 or newer.

```bash
npm ci
npm test              # payments, receipts, chain reader, site and repository checks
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
| `src/` | TypeScript library: build, check, price and send a payment, split it between up to 16 people, read a transaction back from BNB Chain |
| `test/`, `e2e/` | Tests. The browser test in `e2e/` also needs Playwright |
| `scripts/` | Live check, command-line demos, guide for one small real payment |
| `docs/` | The built page. Do not edit by hand |
| `media/` | The demo video, pictures, and the scripts that record them from the built page |

The library also holds an earlier idea: a sealed note that lets a team prove after launch which contract an auditor was paid to check, without naming it before (`npm run demo`). It uses made-up people and a simple bytecode scan, which is not a security audit. Without a scan the note says `REVIEW_REQUIRED` and gives no grade.

## Credits

Code, tests and text were written with AI tools (Claude), directed by a human owner. Made by [ShipBastion](https://shipbastion.com). Not affiliated with Anoma or BNB Chain.

[MIT licence](LICENSE). The AnomaPay SDK and other packages keep their own licences, listed in [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).
