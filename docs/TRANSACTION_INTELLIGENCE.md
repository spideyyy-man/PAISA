# Transaction Intelligence

- **Incoming Money:** Automated observations create `unclassified_incoming` when no existing transaction matches; users classify in place as `income`, `refund`, `transfer`, or `cash_deposit`.
- **Outgoing Money:** Automated observations create `unclassified_outgoing`; users classify in place as `expense`, `cash_withdrawal`, or `transfer` (including credit card bill payments).
- **Lifecycle Monotonicity:** `resolveObservedStatus` prevents stale `pending` or `unknown` observations from downgrading `completed`, `failed`, or `reversed` transactions.
- **Matching (`matchScore.ts`):** Uses `reference` (UTR), `accountId`, `localDate`, `direction`, and `merchant` token overlap, gated strictly on `amount` equality. Never merges on amount or merchant alone.
