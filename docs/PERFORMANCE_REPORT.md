# Performance Report

- **Keyset Pagination:** `SqlTransactionRepository.search` uses keyset pagination on `(occurred_local_date DESC, occurred_at DESC, id DESC)` backed by `ix_tx_date`.
- **SQL Aggregation:** `accountFlows` and `balances` aggregate in SQLite rather than loading all rows into JS memory.
- **Matching Index (v3):** Added `ix_tx_amount_date ON transactions(amount_paise, occurred_local_date) WHERE deleted_at IS NULL` so cross-account evidence matching uses an index lookup instead of a full table scan.
- **Observed Timings (`performance.test.ts` on 10,000+ rows):** `analytics` ~300 ms, `dashboard` ~72 ms, `search` ~86 ms.
