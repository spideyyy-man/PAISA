# Integration Limitations and SMS Feasibility

Status: **Assessment complete for Phase 1 · decision gate open for Phase 2** · Researched 2026-11-28

## 1. Summary

| Source | Phase 1 | Phase 2 | Depends on |
|---|---|---|---|
| Manual entry | ✅ Built | — | nothing |
| CSV statement import | Contract + UI states | ✅ Built | nothing (user-picked file) |
| Bank SMS | ❌ Not built, **no permissions in manifest** | Only after the gate in §2.4 | Distribution channel + Play approval |
| Payment app notifications | ❌ Not built | Only after the gate in §3 | User grants notification access; sideload restrictions |
| Account Aggregator (RBI AA) | ❌ | ❌ | Requires being a regulated FIU, not feasible for a personal app [L] |
| PDF statements | ❌ | Deferred (Phase 3) | Parsing reliability |

The app is fully useful with **manual entry + CSV import**. Nothing in the domain, database or UI assumes SMS exists. [R]

## 2. SMS

### 2.1 Google Play policy (read 2026-11-28)

Sources: [Use of SMS or Call Log permission groups](https://support.google.com/googleplay/android-developer/answer/10208820) (page states its rules are effective January 27, 2027) and [Permissions and APIs that Access Sensitive Information](https://support.google.com/googleplay/android-developer/answer/16558241).

- `READ_SMS`, `RECEIVE_SMS`, `RECEIVE_MMS`, `RECEIVE_WAP_PUSH`, `SEND_SMS` and `WRITE_SMS` are restricted to apps that are the **default SMS, Phone or Assistant handler**.
- Exceptions for non-default apps are temporary, apply "only when there's currently no alternative method", and are **subject to Google Play review and approval**. Two are relevant:
  - **"SMS-based money management"** ("apps that track and manage budget"): `READ_SMS`, `RECEIVE_SMS`, `RECEIVE_MMS`, `RECEIVE_WAP_PUSH`.
  - "SMS-based financial transactions" (UPI, verification for financial transactions), which does not fit Paisa: we do not make payments.
- Requirements: use "only to documented core app functionality"; a **Permissions Declaration Form** in Play Console; no use for other purposes; budgeting apps "may not exfiltrate or share non-financial or personal SMS history"; a declared permission without approval risks removal. The manifest must not even contain the permission "as placeholder".

### 2.2 Eligibility assessment for Paisa

| Factor | Assessment |
|---|---|
| Category fit | Paisa is a budgeting/expense tracker, so the "SMS-based money management" exception exists for exactly this category. |
| Core-functionality test | Weak point: Paisa is deliberately useful without SMS (manual + CSV). Google may judge SMS as not core. **Approval is not guaranteed.** |
| Data handling | Compatible: on-device only, no upload, only financial-sender messages stored. |
| Default SMS handler route | Rejected: building a full SMS app is out of scope and hostile to users. |
| **Conclusion** | Play eligibility is **plausible but uncertain**, and it can only be learnt by submitting a declaration. Plan as if it may be refused. |

### 2.3 If the app is *not* distributed through Play (private APK for 2–3 users)

- Play policy does not apply to an APK installed outside Play, but Android platform rules still do.
- **Android developer verification:** Google is rolling out a requirement that apps installed on certified devices come from verified developers. Regional enforcement began 2026-09-30 (Brazil, Indonesia, Singapore, Thailand), with a global rollout described as "2027 and beyond" ([Android Developers Blog, Mar 2026](https://android-developers.googleblog.com/2026/03/android-developer-verification-rolling-out-to-all-developers.html)). India is not named yet. Installing via ADB or the "advanced flow" remains possible, with deliberate friction. [L]
- **Restricted settings (Android 13+):** apps installed from outside an app store must have "Allow restricted settings" enabled by the user in App info before notification-listener or accessibility access can be granted. Whether newer Android versions extend this to SMS runtime permissions was **not verified**; it will be checked on target devices before any Phase 2 work. [L]

### 2.4 Phase 2 SMS decision gate

SMS work starts only when **all** hold:
1. The distribution channel is decided (Play vs private APK). This is a product decision for the user.
2. If Play: the Permissions Declaration Form is approved for "SMS-based money management". If private: the restricted-settings and verification behaviour is tested on each target phone.
3. A per-sender allow-list design is approved (only known bank/UPI sender IDs are parsed; everything else is discarded unread, so personal SMS are never stored).

Until then the `sms` row in `collection_health` reads `permission_state = 'unavailable'`, and Transaction collection explains why in plain language.

### 2.5 SIM / subscription mapping facts [L]

- `SubscriptionManager.getActiveSubscriptionInfoList()` gives the active SIMs: subscription ID, slot index, carrier display name. It needs `READ_PHONE_STATE` (a dangerous runtime permission, not SMS-restricted).
- `SubscriptionManager.getPhoneNumber(subId)` (API 33+) returns an **empty string when unavailable**. Carriers frequently don't provision the number on the SIM, so it is often blank. Persistent identifiers (ICCID/IMSI) are not available to normal apps since Android 10.
- **No documented subscription extra exists on `SMS_RECEIVED`.** Some OEMs add `android.telephony.extra.SUBSCRIPTION_INDEX`/`SLOT_INDEX`, but this is undocumented and device-dependent.
- Subscription IDs can change when a SIM is removed and re-inserted, or on eSIM swaps.

**Design consequence (already in the schema):**
- Mapping is **always user-confirmed** (`account_subscriptions.confirmed_by_user_at`). The phone number is user-entered, never assumed.
- Evidence carrying a subscription ID that maps to exactly one confirmed account → candidate account. Missing extra, unknown subId, or multiple accounts → **Review Centre**. Never auto-assigned. [R]
- Evidence from a SIM is never assumed to belong to the signed-in user. With several local users on one phone, an SMS goes to the review queue of the user whose mapping claims that SIM. If no user's mapping claims it, it is dropped (not stored). [R]

## 3. Notification listener (payment apps)

- `NotificationListenerService` needs the user to enable notification access in system settings (a special access, not a runtime permission). Play treats notification content as personal and sensitive user data, so it requires prominent disclosure and core-feature justification. [L, verify specific Play wording at Phase 2]
- Sideloaded builds hit Android 13+ restricted settings (§2.3).
- Parsing app notifications is brittle: formats change without notice. Every parsed item is evidence → matching → review, never a direct transaction.
- Gate: the same distribution decision as SMS, plus a package allow-list taken from `payment_sources.package_name`.

## 4. CSV statements

- Bank CSV/Excel exports vary widely (column names, date formats, Dr/Cr columns vs signed amounts, header rows, footer totals). Excel (`.xls/.xlsx`) is not parsed in Phase 2; the user exports as CSV. [L]
- Approach: the user maps columns once per account. The mapping is saved in `import_batches.column_mapping` and reused. A preview shows the parsed rows, errors, duplicates and candidates before anything is written.
- Amounts are parsed with the integer paise parser (Indian digit grouping, `Dr`/`Cr`, parentheses negatives). Ambiguous dates (`03/04/2026`) need the user's explicit date-format choice. Paisa never guesses.

## 5. What Paisa will never do

Claim a source is collecting when it isn't · show "synced" for a local-only feature · treat parsed evidence as a confirmed transaction without a rule from FINANCIAL_RULES §5 or a user action · request a permission before the user starts the feature that needs it.
