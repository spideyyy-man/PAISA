# Payment Source Mapping

- **Separation of Concerns:** Payment applications (`Google Pay`, `PhonePe`, `BHIM`, `WhatsApp Pay`, `FamApp`, `Paytm`, `Amazon Pay`) are stored in `payment_sources`, separate from financial `accounts`.
- **Many-to-Many:** `payment_source_account_mappings` allows one payment app to use multiple bank accounts and one bank account to be accessed by multiple payment apps.
- **No Permanent Pinning:** `ingestionUseCases.resolveAccountId` resolves an account only on explicit evidence (`accountId`, `VPA` alias, unique `last4`, or single active mapping). Multi-account apps without an account hint route to `needs_review_ambiguous_account`.
- **Stored-Value Wallets:** Wallet events (e.g., FamApp Wallet) resolve to the separate `wallet` account rather than a linked bank account.
