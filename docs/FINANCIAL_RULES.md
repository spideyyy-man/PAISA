# Financial Rules and Domain Model

Status: **Proposed — awaiting approval** · Last updated: 2026-11-28

Labels used: **[R]** confirmed requirement (from the brief) · **[D]** engineering decision · **[A]** assumption · **[X]** deferred · **[L]** technical limitation.

These rules are the single source of truth. The domain layer (`src/domain`) implements them; the database enforces what it can; tests prove them. A screen may only *display* the results of these rules, never re-derive them.

---

## 1. Money

| Rule | Detail |
|---|---|
| [R] Unit | All amounts are **integer paise** (`₹125.50 = 12550`). Type: `Paise` (branded `number`). |
| [D] Range | `Number.isSafeInteger(v)` must hold for every stored or computed value. Max safe ≈ 9.007 × 10¹⁵ paise (≈ ₹90 lakh crore), far beyond personal use, so `BigInt` is not needed. Any operation that leaves the safe range throws `MoneyOverflowError`. |
| [R] No floats | Parsing never uses `parseFloat(x) * 100`. Input strings are parsed digit by digit: optional `₹`/`Rs`/`INR`, Indian or Western digit grouping, at most 2 decimal digits. A third decimal digit is a validation error, never rounding. |
| [D] Arithmetic | Only `add`, `subtract`, `negate`, `abs`, `sum`, `compare`, and `percentOf` (which returns basis points, an integer, for charts). No division of money except in `percentOf`. |
| [D] Sign convention | **Asset-positive.** A ledger amount is the change to the account's balance as the user owns it: positive raises an asset or *reduces* a liability; negative lowers an asset or *increases* a liability. |
| [D] Display | Formatted from integers: rupees = `Math.trunc(p / 100)` grouped with a hoisted `Intl.NumberFormat('en-IN')`, paise = `abs(p % 100)` padded to 2 digits. Credit card balances display as a positive "outstanding" amount. |
| [R] Currency | `INR` only. The `currency` column exists with `CHECK (currency = 'INR')` so multi-currency stays a migration, not a rewrite. [X] |

## 2. Accounts

| Kind | Nature | Notes |
|---|---|---|
| `savings` | asset | Bank savings account |
| `current` | asset | Bank current account |
| `wallet` | asset | Prepaid wallet (Paytm wallet, Amazon Pay balance, …) |
| `cash` | asset | Physical cash; usually one per user |
| `credit_card` | **liability** | Outstanding is stored as a negative balance |

- [R] Payment apps (GPay, PhonePe, Paytm UPI…) are **payment sources**, not accounts. A payment source maps to one or more accounts.
- [D] **Opening balance** = `opening_balance_paise` as of `opening_balance_date` (local date). It is **immutable after creation**. A correction is an `adjustment` transaction with reason `opening_balance_correction` (auditable). [R]
- [D] Archived accounts keep all history and still count toward net position if they have a non-zero balance (the UI warns before archiving a non-zero account). New transactions cannot target an archived account.

### 2.1 Calculated balance [R]

```
calculated_balance(account) =
    opening_balance_paise
  + Σ ledger_entries.amount_paise
      where transaction.status = 'completed'
        and transaction.deleted_at IS NULL
        and transaction.occurred_local_date >= account.opening_balance_date
```

- [D] Entries dated **before** the opening date are history: they count in analytics but **not** in the balance, because the opening balance already contains them. The UI shows the note "Before opening date — not part of balance".
- [R] `pending` amounts are shown separately as "Pending: −₹x". They never change the calculated balance. On a credit card the pending amount is shown as a change in what is owed, so a pending purchase of ₹500 reads "Pending: ₹500" beside the outstanding figure.
- [R] The label is always **"Calculated balance"**. The word "live" is never used, and no "verified" badge appears unless a reconciliation matched on that date.

### 2.2 Three balance figures per account [R]

1. **Calculated balance** — formula above.
2. **Last reconciled statement balance** — from the latest `reconciliation_records` row, with its date.
3. **Difference** — `statement − calculated as of the statement date`. Any non-zero value is flagged "Needs review".

### 2.3 Portfolio totals

- **Total assets** = Σ calculated balances of asset accounts (each may be negative, e.g. an overdrawn account, and is shown as is).
- **Total liabilities (outstanding)** = Σ `−balance` of liability accounts where the balance < 0. A card with a positive balance (overpaid) appears under assets as "Card credit".
- **Net position** = total assets − total liabilities. The Home "Total balance" card shows **Net position**, with assets and liabilities beneath it. [D]

## 3. Transactions

### 3.1 Types and ledger shape [R types, D shapes]

| Type | Ledger entries | Category | Income/expense effect |
|---|---|---|---|
| `expense` | 1 entry: `−amount` on the paying account (a card purchase raises the outstanding) | required (expense kind) | Expense |
| `income` | 1 entry: `+amount` on the receiving account | required (income kind) | Income |
| `transfer` | 2 entries: `−amount` on *from*, `+amount` on *to*; sum = 0 | none | **None** |
| `cash_withdrawal` | like transfer: bank/wallet/card → cash account | none | **None** |
| `cash_deposit` | like transfer: cash → bank account | none | **None** |
| `refund` | 1 entry: `+amount` on the refund account | inherited from the original; required if there is no original | **Reduces expense** |
| `adjustment` | 1 entry, either sign | none | **None** |

- [D] **Transfer fees** are a separate `expense` transaction (category "Bank charges") with `parent_transaction_id` = the transfer. A transfer stays sum-zero, and the fee is an expense.
- [D] **Credit card payment** = `transfer` from a bank account to the card. It is never an expense, because the purchases were already expenses. [R]
- [D] A credit card cash advance = `cash_withdrawal` from the card.
- [D] DB guard: `UNIQUE(transaction_id, account_id)` on `ledger_entries` makes a self-transfer impossible at storage level. The use case rejects it earlier with a friendly error.
- [D] Combination rules (use case validation):
  - transfer: from ≠ to; both active.
  - cash_withdrawal: *to* must be `cash`; *from* must not be `cash`.
  - cash_deposit: *from* must be `cash`; *to* must be savings/current.
  - refund: the original must be an `expense` that is not deleted, and Σ refunds (completed + pending, not deleted) + this refund ≤ the original amount.

### 3.2 Status [R]

`pending` · `completed` · `failed` · `reversed` · `unknown`

| Status | In balance | In income/expense totals | Shown |
|---|---|---|---|
| completed | yes | yes | normally |
| pending | no (shown as pending) | no | "Pending" badge |
| failed | no | no | "Failed" badge, muted |
| reversed | no (net effect zero) | no | "Reversed" badge, struck-through amount |
| unknown | no | no | "Unknown" badge plus a Review Centre item |

Allowed transitions (anything else → `InvalidStatusTransitionError`):

```
pending   → completed | failed | unknown
unknown   → completed | pending | failed
completed → reversed
failed    → (terminal)
reversed  → (terminal)
```

- [D] Every transition writes an `audit_events` row (`status_change`, before/after, reason).
- [D] Manual entries default to `completed`. CSV-imported rows are `completed` (they come from a bank statement).
- [A] A bank reversal that shows up as a separate credit in a statement is matched by the user in review: either mark the original `reversed`, or keep it and record the credit as a refund.

### 3.3 Edits and deletion [R traceable corrections]

- [D] Editing a completed transaction is allowed. The use case replaces its ledger entries **inside one DB transaction** and writes `audit_events` with before/after JSON.
- [D] "Delete" is a **soft delete** (`deleted_at` and `deleted_reason`). The row and its entries remain but are excluded everywhere. Restore is possible. No hard delete of financial history exists in the app except **Delete all my data**, a deliberate, password-confirmed action.
- [D] A transaction that has refunds cannot be deleted until the refunds are deleted or unlinked.

### 3.4 Time [R]

- `occurred_at` = UTC epoch milliseconds. `occurred_tz_offset_min` = the device offset at entry (IST = +330). `occurred_local_date` = `YYYY-MM-DD` in that offset.
- Grouping, periods and month boundaries use `occurred_local_date`, so a transaction at 23:30 IST stays on its Indian calendar date even if the device later changes timezone.

## 4. Period metrics (Home, Transactions summary, Analytics)

For a period `[start, end]` of local dates, considering only `completed`, non-deleted transactions:

| Metric | Definition |
|---|---|
| Income | Σ `income` amounts |
| Gross expenses | Σ `expense` amounts (includes transfer fees) |
| Refunds | Σ `refund` amounts dated in the period (cash basis) |
| **Expenses (net)** | Gross expenses − refunds. The value shown on cards, labelled "Expenses" with the sub-line "after ₹x refunds" when refunds > 0 |
| **Net cash flow** | Income − net expenses |
| Transaction count | Count of transactions of every type except `adjustment`, status `completed` or `pending`, not deleted |
| Category spend | Σ expenses by category − Σ refunds by the original's category (a refund without an original uses its own category) |

- [R] Transfers, cash withdrawals/deposits and adjustments **never** appear in income, expense, net cash flow or category charts.
- [D] Category spend can go negative in a period, e.g. a large refund for an earlier month's purchase. Charts clamp the slice to 0 and list the item as "Net refund".

## 5. Evidence, duplicates and matching [R]

- **Evidence** = a raw observation of a financial event: a CSV row, and later an SMS or app notification. It lives in `transaction_evidence`, **never** in `transactions`.
- One financial event → one transaction → many evidence rows (`transaction_evidence.transaction_id`).

### 5.1 Idempotent ingestion

`dedupe_key = sha256(source | account hint | normalized fields | occurrence ordinal)`, with `UNIQUE(source, dedupe_key)`.

- CSV: normalized date, amount, direction, description, running balance (if present), plus the ordinal of identical rows within the file. Re-importing the same file creates **zero** new evidence.
- SMS/notification (Phase 2): sender, body hash, received timestamp, subscription ID.

### 5.2 Matching score (deterministic, integer 0–100)

The gate is that the amount must be equal. A different amount never becomes a candidate.

| Signal | Points |
|---|---|
| Reference/UTR equal (normalized, non-empty) | +60 |
| Same resolved account | +15 |
| Date within ±1 day / ±3 days | +15 / +5 |
| Direction consistent with type | +5 |
| Merchant token overlap ≥ 50% | +5 |

| Outcome | Rule |
|---|---|
| **Auto-link** (`link_method = auto_exact`) | Reference equal **and** amount equal **and** account equal **and** exactly one such transaction exists **and** that transaction has no other evidence from the same source. The link is reversible in Transaction details. |
| **Review candidate** | Score ≥ 35 (≥ 40 when both sides carry different references) and not auto-linked → `match_candidates` row, evidence state `needs_review`. Two different references of the same kind (for example both 12-digit UPI numbers) are two payments and are never a candidate. |
| **Unmatched** | No candidate at that score → evidence `needs_review` (user may create a transaction or ignore it). In the CSV preview, unmatched rows can be bulk-confirmed as new transactions. |
| [R] **Never** | Silently merge on a score, or auto-create transactions from SMS/notification evidence. |

### 5.3 Account resolution for evidence [R]

Order: explicit import account (CSV) → alias match (`account_aliases`, exactly one hit) → SIM subscription mapping (Phase 2, exactly one confirmed mapping) → **otherwise Review Centre**. Ambiguity (two or more hits) is never guessed.

- An account number shown in the message is tried before a UPI ID.
- An app's linked account is not used when the message shows digits that are not that account's.
- An SMS or app alert of a reversal with no matching original is posted as a completed, unclassified credit.

### 5.1 Automatic filing of captured payments
Setting `auto_file_captured` (on unless turned off). Applies to completed SMS, notification and provider events once the account is known; shared receipts still ask.
- Category: the user's last choice for the merchant, else a known merchant name (debits) or salary/interest wording (credits), else Uncategorised / Uncategorised income, flagged `needsReview`.
- ATM, cash, wallet top-up and card-bill movements stay unclassified, as do merchants remembered as transfers, and money coming in from a merchant remembered as a refund or as spending. A remembered refund does not affect the next purchase from that merchant, and does not replace its remembered spending category. When a later message names an unnamed payment that is still flagged and has no real category, it is filed again under that name.
- A debit and a credit with the same UPI reference in two of the user's accounts become one transfer. Without a shared reference they are never merged.
- Statement rows follow the same own-money rule: card bills, ATM and cash, wallet top-ups, self transfers and refunds move the balance but are created unclassified and flagged `needsReview`, so they are not counted as spending or income until sorted. The same applies when a row left for review is created later: it needs no category. Other statement rows use the same category order as captured payments (last choice for the merchant, known name, Uncategorised) but are not flagged. A row whose merchant is remembered as a transfer, or money in from a merchant remembered as a refund or as spending, is created unclassified and flagged.
- A flagged transaction, and any expense or income row from a statement, can still be reclassified, including into a transfer. The matching row on the other account is folded into that transfer unless the user has edited it.
- SMS and app alerts that were waiting for an account are linked to a payment with the same reference, amount and direction once another captured message records it. A payment typed by hand or imported does not link them.
- The same amount and direction on two accounts within a day, seen by different sources, is flagged in Pending and never merged on its own.

## 6. Reconciliation [R]

1. The user enters (or an import supplies) a statement closing balance for a date.
2. The system computes the calculated balance as of that date (§2.1, restricted to `occurred_local_date ≤ date`).
3. `difference = statement − calculated`. If it is zero → `matched`. Otherwise → `difference_open`.
4. The user resolves it by (a) finding missing or duplicate transactions (deep link to the account's filtered list), (b) recording an `adjustment` with reason `reconciliation` (`resolved_with_adjustment`), or (c) accepting the difference with a note (`difference_accepted`).
5. Only the check with the newest statement date counts as an open difference to resolve, and only for accounts that are not archived. An older open difference can be checked again or accepted with a note, but not adjusted, because an adjustment on that date would break the newer check.

## 7. Invariants checked by tests

1. For every transaction of type transfer/cash_withdrawal/cash_deposit: Σ entries = 0, exactly 2 entries, distinct accounts.
2. Expense: exactly 1 entry, amount = −`amount_paise`. Income/refund: exactly 1 entry, amount = +`amount_paise`.
3. Σ refunds of an original ≤ the original amount.
4. A failed/reversed/unknown/pending/deleted transaction contributes 0 to any balance or total.
5. A transfer changes no income, expense, net cash flow or net position (ignoring fees).
6. A card purchase followed by a full card payment: expense counted once, card outstanding back to its prior value, bank lower by the amount.
7. Status transitions outside §3.2 are rejected.
8. Re-ingesting identical evidence is a no-op.
9. Every money value is a safe integer.
