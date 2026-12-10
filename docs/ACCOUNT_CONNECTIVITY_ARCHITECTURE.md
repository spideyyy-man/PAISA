# Account Connectivity Architecture

- **Port:** `BankConnectivityProvider` (`src/application/ports/connectivity.ts`).
- **Default Provider:** `UnavailableBankConnectivityProvider` — honestly reports `connection_unavailable` on standalone offline builds without an RBI-regulated FIU partner or TSP backend.
- **Consent Lifecycle:** Tracked in `bank_consents` (`pending`, `active`, `paused`, `revoked`, `expired`, `failed`, `unavailable`).
- **Account Connection States:** `connected`, `manually_tracked`, `connection_unavailable`, `requires_attention`, `disconnected`.
- **Security Rule:** Paisa never requests or stores internet banking passwords, UPI PINs, OTPs, or card PINs.
- **Manual Fallback:** Account creation, transactions, classification, reconciliation, and reporting always work offline when connectivity is unavailable.

## Plan: Account Aggregator through a licensed partner (not built)

Paisa cannot call AA directly: only RBI-licensed NBFC-AAs run consent, and data goes to a regulated Financial Information User (FIU). A personal app gets there only through a partner that is (or sponsors) the FIU.

**What it needs before any code**
1. A legal entity (company/LLP) — partners contract with businesses, not individuals.
2. A partner acting as or sponsoring the FIU: an AA such as Finvu or Anumati, or a TSP such as Setu. Commercials, KYC and a data-use agreement.
3. A small server (the existing `BankConnectivityProvider` port is the client side). AA responses are encrypted to the FIU's keys, so the decryption key cannot live in the app.
4. DPDP Act consent notices and a retention/deletion policy for the server copy.

**Shape of the build once those exist**
- Server: create consent (purpose code for personal finance, FI types DEPOSIT/CREDIT_CARD, periodic fetch), receive the consent-approved webhook, fetch FI data, decrypt, forward to the device over an authenticated channel, keep nothing longer than needed.
- App: a `PartnerAaProvider` implementing `BankConnectivityProvider` (consent redirect → `discoverAccounts` → `syncAccount`). Ingestion is already in place (`source: 'account_aggregator'`, structured fields, idempotent `externalEventId`, reconciliation against reported balances).
- The app gains INTERNET, limited to the partner/server host.

**Cost of choosing this:** the app stops being offline-only; there is a running server to secure and pay for; the partner relationship and regulation are ongoing. Bank SMS + notifications + PDF/CSV statements (all on-device) cover most of the same data without these.
