# Financial Invariants

1. **Integer Paise:** All monetary amounts are stored and computed as integer paise (`Paise`), validated via `assertPaise`.
2. **Atomic Ledger Writes:** Every transaction and its `ledger_entries` are validated by `buildLedgerEntries` / `entriesAreValid` and written inside a `UnitOfWork` SQLite transaction.
3. **Movements & Neutrality:** `transfer`, `cash_withdrawal`, `cash_deposit`, and `adjustment` never affect `income` or `expenses` in `periodMetrics.ts`.
4. **Provisional Unclassified Transactions:** `unclassified_incoming` and `unclassified_outgoing` affect account balances immediately (`+amount` / `-amount`) but are excluded from confirmed `income` and `expenses` analytics until classified.
5. **In-Place Classification:** `classifyTransaction` replaces the existing transaction and its `ledger_entries` atomically without creating duplicate postings.
6. **Credit Cards:** Stored asset-positively (outstanding debt is negative); `portfolioTotals` separates liabilities from assets, and `availableCredit` is never added to assets.
