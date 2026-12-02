# Overnight Changelog

- **Migrations:** Added v2 (`connectivity_and_unclassified`) and v3 (`scalability_and_evidence_meta`).
- **Backup Snapshot:** Added `bank_consents` to `SNAPSHOT_TABLES` in `vaultSnapshot.ts` and `verifyBackup` in `authService.ts`.
- **Review Centre:** Added dedicated Unclassified transactions queue in `ReviewScreens.tsx` and ambiguous account confirmation in `UnmatchedReviewScreen.tsx`.
- **Android UX:** Fixed `Screen` keyboard avoidance and Android Back keyboard-first dismissal (`layout.tsx`), and added focus chaining & scroll-into-view in `SignUpScreen.tsx`.
- **Verification:** Added `connectivityAndIngestion.test.ts` and `overnightHardening.test.ts` (including property-based and fault-injection tests).
