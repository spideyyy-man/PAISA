# Optional Outbound Email Reminders (Resend)

Paisa's daily 9 PM reconciliation reminders work **100% locally and offline** via Android `WorkManager` (`ReconcileReminderWorker.kt`) and in-app fallback banners (`HomeScreen.tsx`).

## Architectural & Privacy Decision
- **Not bundled in the APK:** Resend API keys (`RESEND_API_KEY`) must **never** be placed in the Android app, JavaScript bundle, `.env` committed to Git, or client logs.
- **No Gmail inbox reading:** Resend is outbound-only and is never used to read user emails.
- **Zero-backend default:** Paisa does not deploy a cloud backend by default so all financial metadata stays strictly on-device.

## Optional Server-Side Setup (If Needed Later)
If you deploy a personal server-side cron/webhook (e.g., Cloudflare Worker or Vercel Function) to send an outbound reminder email without any financial balances or account names:
1. Set `RESEND_API_KEY` as a server-side environment secret (`process.env.RESEND_API_KEY`).
2. Send only a generic non-sensitive prompt (*"Time for your daily Paisa balance check"*).
3. Keep local `WorkManager` reminders enabled as the primary mechanism.
