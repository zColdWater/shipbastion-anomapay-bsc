import { BSC_ANOMA_ERC20_FORWARDER } from '../../../src/constants';
import type { PracticePayment } from '../lib/anomapay';

/** Off the main path, closed by default. The only place that uses protocol terms. */
export function TechnicalDetails({ payment: p }: { payment: PracticePayment }) {
  const rows: Array<[string, string]> = [
    ['Built with', '@anomaorg/anoma-app-sdk 2.0.1, running as WebAssembly in this browser'],
    ['Code path', 'preparePayment, then submitPayment (src/payment.ts), the code we wrote for real payments. The service is the demo one (src/backend.ts).'],
    ['Resources', `${p.inputs} consumed, ${p.outputs} created (payment, fee, and change to the client)`],
    ['Fee', `${p.fee}, made up by the demo service`],
    ['Amounts balance per asset', p.amountsBalance ? 'Yes' : 'No'],
    ['Authority signature over the action tree', p.approvalValid ? 'Valid' : 'Not valid'],
    [
      'Note encrypted to the payee’s key by this page',
      `${p.freelancerOpenedNote === null ? 'Payee’s key is not in this browser' : p.freelancerOpenedNote ? 'Payee decrypted it' : 'Payee could not decrypt it'}; ${p.strangerOpenedNote ? 'a random key decrypted it' : 'a random key could not'}`,
    ],
    ['Token forwarder on BNB Chain', BSC_ANOMA_ERC20_FORWARDER],
    ['Demo service', `Reference ${p.reference}. It reported ${p.steps.join(', ')} without making a proof.`],
    ['Transaction hash', 'None. Nothing was sent, and the practice balance isn’t on BNB Chain, so AnomaPay would refuse this payment.'],
  ];

  return (
    <details className="tech">
      <summary>Technical details</summary>
      <dl>
        {rows.map(([k, v]) => (
          <div key={k}>
            <dt>{k}</dt>
            <dd>{v}</dd>
          </div>
        ))}
        <div>
          <dt>Nullifier and commitments a real payment would publish</dt>
          <dd>
            {p.publicCodes.map((c) => (
              <code key={c}>{c}</code>
            ))}
          </dd>
        </div>
      </dl>
      <h3>The payment as the SDK built it</h3>
      <pre tabIndex={0}>{p.payload}</pre>
    </details>
  );
}
