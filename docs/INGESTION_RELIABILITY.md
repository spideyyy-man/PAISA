# Ingestion Reliability

- **Evidence-First:** Source adapters never write directly to `transactions` or `ledger_entries`. All inputs enter `ingestionUseCases.ingestObservation` and persist to `transaction_evidence` first.
- **Idempotency:** Enforced at the database level via `UNIQUE (source, dedupe_key)` and `UNIQUE (source, external_event_id) WHERE external_event_id IS NOT NULL`.
- **Metadata:** `transaction_evidence` retains `parser_version`, `retry_count`, `parse_confidence`, `parsed_status`, `parsed_balance_type`, `payment_source_id`, and raw payload inside the encrypted SQLCipher vault.
