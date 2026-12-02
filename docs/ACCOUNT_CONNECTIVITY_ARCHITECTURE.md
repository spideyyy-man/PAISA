# Account Connectivity Architecture

- **Port:** `BankConnectivityProvider` (`src/application/ports/connectivity.ts`).
- **Default Provider:** `UnavailableBankConnectivityProvider` — honestly reports `connection_unavailable` on standalone offline builds without an RBI-regulated FIU partner or TSP backend.
- **Consent Lifecycle:** Tracked in `bank_consents` (`pending`, `active`, `paused`, `revoked`, `expired`, `failed`, `unavailable`).
- **Account Connection States:** `connected`, `manually_tracked`, `connection_unavailable`, `requires_attention`, `disconnected`.
- **Security Rule:** Paisa never requests or stores internet banking passwords, UPI PINs, OTPs, or card PINs.
- **Manual Fallback:** Account creation, transactions, classification, reconciliation, and reporting always work offline when connectivity is unavailable.
