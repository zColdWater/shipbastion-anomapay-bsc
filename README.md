# Private Invoice

**Get paid into your own AnomaPay account, then check on BNB Chain whether the public can see a payment.** You send an invoice link. Your client pays USDC or USDT to that account in [AnomaPay](https://anomapay.app/)'s own app, with the account and the amount already filled in. This site never holds the money.

**Your client needs an AnomaPay account with money in it.** Without one, AnomaPay asks them to sign up first, and adding the money is public. You need an AnomaPay account too.

It doesn't stop at the payment link: paste the payment's code and it says whether the public can see that payment, and whether it is older than your invoice.

### [Open the demo](https://zcoldwater.github.io/shipbastion-anomapay-bsc/) and press **Check a real private payment now**

The page reads a stranger's payment from BNB Chain while you watch. No sign-up, no wallet, no real money: the payment you can make in the demo is practice. Built for the BNB Privacy Hackathon, AnomaPay track.

[Watch the two-minute video](media/private-invoice-demo.mp4) (captions, no sound).

| What anyone sees after an ordinary transfer | What anyone sees after an AnomaPay payment |
|---|---|
| ![Invoice with both wallet addresses and the amount of 1,200 USDC readable](images/ordinary-transfer.png) | ![The same invoice with sender, receiver, work and amount blacked out](images/with-anomapay.png) |

## The problem

An ordinary payment on BNB Chain shows everyone both wallets and the amount. A client who pays a freelancer once can look up that wallet and see what the other clients pay.

AnomaPay hides this for as long as the money stays inside it. If your client sends it out to an ordinary wallet instead, anyone can see that wallet and the amount. So it helps to check which kind of payment you got.

## Try it in one minute

1. Press **Check a real private payment now**. The page looks up a payment a stranger made on 28 December 2026 and says what the public can see of it. That took 1.2 to 1.8 seconds in 12 runs on 30 December 2026.
2. Beside it, switch the same invoice between **AnomaPay** and **an ordinary transfer**.
3. Press **Pay this example in practice**, **Open it as the client**, then **Pay 1,200.00 USDC privately**.
4. Pick a person to see their copy: the freelancer, the client, anyone online, AnomaPay or the accountant.
5. Under **Accountant**, open the receipt. The page works its payment code out again from the amount, the currency and most of the account address. It also says what it can't check.

The same check runs from the command line, in a copy of the code:

```bash
npm ci && npm run build
node --experimental-strip-types scripts/record-live-proof.ts --check 0x79385c62cbe04e6d722fae0d48f439e225ce64cb6d98493e899ae388561dfe11
```

It should say `Private payment confirmed in block 142012152`.

## Two weak points

1. **We have made no AnomaPay payment of our own yet.** The payment in the demo is practice, and the private payment that the page looks up was made by a stranger. We have followed the payment link as far as AnomaPay's log-in, not beyond it.
2. **A payment made inside AnomaPay's app can't be matched to an invoice.** Because it is private, BNB Chain doesn't show who paid, who was paid or how much. The page can say that it was private and whether it is older than the invoice. To see that your money arrived, look in AnomaPay.

## Why use this

- **It bills to your own AnomaPay account.** Paste your AnomaPay address into the invoice. This page gives you no new wallet or key to look after. Check [which AnomaPay account you need](#what-is-not-private) before you bill real clients.
- **Your client doesn't type the details.** One button opens AnomaPay with the account, the currency and the amount filled in. They log in and confirm there. Without an AnomaPay account that has money in it, they sign up and add the money first. The invoice says so above the button.
- **It refuses an invoice link that can't work.** If the account in a link isn't a complete AnomaPay address, or the AnomaPay link in it asks for another amount, the page shows nothing to pay. It can't tell whose account it is, so clients should only pay an invoice they expected.
- **It checks the payment afterwards.** The page reads BNB Chain and says whether a payment was private, moved money in or out of AnomaPay in public, or had nothing to do with AnomaPay.

## Paying an invoice

| | What the client does | What the public sees | Can this page show that the invoice was paid? |
|---|---|---|---|
| In AnomaPay | Presses one button, then logs in and confirms in AnomaPay's app. Needs an account there with money in it | From an AnomaPay balance: that some private payment happened | No. Look in AnomaPay |
| Practice | Presses one button | Nothing: no money moves | No |

**What the receipt can show.** After a practice payment you can open a receipt link. The page works the payment code out again from the amount, the currency and the account in that link, and says whether it gets the same code. If one of the three was edited and the code was left as it was, the receipt doesn't fit, except for one part of the account address (its discovery key), which isn't in the code: a change there isn't noticed.

It doesn't make the receipt an original. The invoice number, the date, the names and the work are not part of the code. Someone who also makes a new code to fit can change the amount, the currency and the account without being caught, and a practice receipt has nothing on BNB Chain to compare it with. Next to the result, the page says what it can't check.

Every link also ends in a short check sum. If a link was cut short, or edited without a new check sum, the page doesn't open it and says that it is incomplete or was changed. Anyone can make a new check sum.

**Paying straight from an ordinary wallet is switched off.** We built it and tested it on a local copy of BNB Chain, and its code and tests are in this repository ([`src/walletPayment.ts`](src/walletPayment.ts), [`test/wallet-payment.test.ts`](test/wallet-payment.test.ts)). It is off, and its code is not in the published page, because it would take real money, has never carried a real payment, and we have not asked AnomaPay's makers for permission.

## How it uses AnomaPay

- **Practice payment.** AnomaPay's own SDK runs in your browser. It creates the accounts, builds the payment and the change, and signs them, and the finished payment is checked again from its raw form. The Pay button runs the code we wrote for real payments (`src/payment.ts`), connected to a demo service (`src/backend.ts`) that sends nothing.
- **Payment in AnomaPay's app.** From your address the page writes AnomaPay's own request link ([`src/requestLink.ts`](src/requestLink.ts)). The format is not documented: we read it from AnomaPay's public web app and tried it there on 30 December 2026 with a made-up account, up to the log-in. The copy steps are still there in case it changes.
- **Check on BNB Chain.** The page reads AnomaPay's contract events in a transaction. It tells a private payment from a deposit or withdrawal, which are public.
- **Receipt.** The page recomputes the payment code from the amount, the currency and three of the four keys in the account address ([`src/paymentReceipt.ts`](src/paymentReceipt.ts)). [What that can and can't show](#paying-an-invoice).

## What is real and what is not

| Part | Status |
|---|---|
| Accounts, payment, signature and checks in the demo | Real AnomaPay SDK, running in your browser |
| Contract addresses | AnomaPay's production contracts on BNB Chain. `npm run preflight` looks them up on the chain |
| Checking a payment on BNB Chain | Real. It reads the chain when you press the button. Tried on 20 real AnomaPay transactions of 27 and 28 December 2026: 2 private payments, 9 deposits, 7 withdrawals and 2 of another kind |
| Money in the demo | Practice. Nothing is sent, no zero-knowledge proof is made, no transaction exists |
| Fee and progress in the demo | Made up by the demo service. The page says so |
| Our own payment on BNB Chain | None yet. If we make one, the demo's footer links to it |
| Paying straight from a wallet | Switched off. Tested with the real code of Permit2, AnomaPay's token contract, USDC and USDT in a local copy of BNB Chain. AnomaPay's service was a stand-in there, so the proof itself is not tested |
| Permission to use AnomaPay's service | Not asked for yet. The published page doesn't call it. Anoma's guide tells developers to [ask Heliax for access](https://docs.anoma.net/build-simple-app). On 30 December 2026 the service answered our requests without a key and named a fee of 0 for a payment we built with throwaway keys. We did not ask it to send one |
| Sending from a private balance with our code (`src/payment.ts`) | Runs in the demo with the demo service, and in the tests with a mock service. Never yet with AnomaPay's own |

## What is not private

- **Moving money in or out of AnomaPay.** Anyone can see that wallet and that amount. A client who is new to AnomaPay has to do this before paying you.
- **Large amounts.** On 29 December 2026 the private pool on BNB Chain held about 1,450 USDC and 1,840 USDT, so a big deposit or withdrawal stands out.
- **AnomaPay's service.** It sees the accounts and the amount while it makes the proof, and so does the data centre it runs in. AnomaPay says that its service can't spend the money. See [AnomaPay's trust model](https://docs.anoma.net/anoma-pay-trust-model).
- **The invoice link.** Anyone who has it can read the invoice.

**Before you bill real clients:** the terms of AnomaPay's app, as we read them in December 2026, allow personal use only, and that covers its service too. AnomaPay also offers a separate [business account](https://anomapay.app/business). Check which one applies to you.

## Run it yourself

You need Node.js 22 or newer.

```bash
npm ci
npm test              # payments, wallet payments on a local copy of BNB Chain, receipts, chain reader, site
npm run preflight     # asks BNB Chain whether AnomaPay's contracts are ready, no wallet needed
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
| `test/`, `e2e/` | Tests. The browser tests in `e2e/` also need Playwright. Two of them build a copy of the page with the wallet payment switched on |
| `scripts/` | Check of a real payment, command-line demos, guide for one small real payment |
| `docs/` | The built page. Do not edit by hand |
| `media/` | The demo video, pictures, and the scripts that record them from the built page |

The library also holds an earlier idea: a sealed note that lets a team prove after launch which contract an auditor was paid to check, without naming it before (`npm run demo`). It uses made-up people and a simple bytecode scan, which is not a security audit. Without a scan the note says `REVIEW_REQUIRED` and gives no grade.

## Credits

Code, tests and text were written with AI tools (Claude), directed by a human owner. Made by [ShipBastion](https://shipbastion.com). Not affiliated with Anoma or BNB Chain.

[MIT licence](LICENSE). The AnomaPay SDK and other packages keep their own licences, listed in [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).
