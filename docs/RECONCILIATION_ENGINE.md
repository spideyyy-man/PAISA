# Reconciliation Engine

- **Separate Balances:** Tracks `openingBalance`, `calculated` ledger balance, `bankBalance` (with `bankBalanceType`: `available` | `ledger`, `bankBalanceSource`, `bankBalanceAt`), `pending`, and `reconciliation` history.
- **Discrepancy Handling:** `reconciliationUseCases` and `connectivityUseCases.syncAccount` compare calculated vs observed balances on the effective date and create `reconciliation_records` (`difference_open`).
- **No Fabricated Transactions:** Paisa never creates invented income or expense entries to force balances to match. Differences are resolved only via explicit user action (`resolveWithAdjustment` or `acceptDifference` with required note).
