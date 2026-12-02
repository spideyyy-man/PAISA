# Android Resilience

- **Keyboard & Back Navigation (`src/design-system/components/layout.tsx`, `SignUpScreen.tsx`):** `Screen` wraps content and sticky footers in `KeyboardAvoidingView` and intercepts Android `hardwareBackPress` while the keyboard is visible so the first Back press dismisses the keyboard and the second navigates. `SignUpScreen` chains `returnKeyType` / `onSubmitEditing` across all fields and scrolls focused fields into view.
- **Native Crypto (`modules/paisa-crypto`):** Argon2id and AES-256-GCM run off the JS thread via Expo Modules `AsyncFunction`.
- **Permissions Compliance:** `READ_SMS` and `RECEIVE_SMS` remain blocked in `app.json` and `AndroidManifest.xml`.
