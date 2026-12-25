import type { AccountKind } from '../accounts/account';

export type PaymentAppKind = 'upi_app' | 'debit_card' | 'credit_card' | 'net_banking' | 'wallet_app' | 'other';

export type SupportedBank = {
  id: string;
  name: string;
  shortName: string;
  aaFipId: string | null;
  aaSupported: boolean;
  defaultKinds: AccountKind[];
};

/**
 * Major Indian banks & AA FIP identifiers.
 * Note: AA connectivity requires an RBI-regulated FIU + TSP backend; on a standalone
 * personal device without an FIU partner, `aaSupported` indicates ecosystem support
 * while runtime availability is governed by the active BankConnectivityProvider.
 */
export const INDIAN_BANKS: readonly SupportedBank[] = [
  { id: 'sbi', name: 'State Bank of India', shortName: 'SBI', aaFipId: 'SBI-FIP', aaSupported: true, defaultKinds: ['savings', 'current', 'credit_card'] },
  { id: 'hdfc', name: 'HDFC Bank', shortName: 'HDFC', aaFipId: 'HDFC-FIP', aaSupported: true, defaultKinds: ['savings', 'current', 'credit_card'] },
  { id: 'icici', name: 'ICICI Bank', shortName: 'ICICI', aaFipId: 'ICICI-FIP', aaSupported: true, defaultKinds: ['savings', 'current', 'credit_card'] },
  { id: 'axis', name: 'Axis Bank', shortName: 'Axis', aaFipId: 'AXIS-FIP', aaSupported: true, defaultKinds: ['savings', 'current', 'credit_card'] },
  { id: 'kotak', name: 'Kotak Mahindra Bank', shortName: 'Kotak', aaFipId: 'KOTAK-FIP', aaSupported: true, defaultKinds: ['savings', 'current', 'credit_card'] },
  { id: 'idfc', name: 'IDFC FIRST Bank', shortName: 'IDFC First', aaFipId: 'IDFC-FIP', aaSupported: true, defaultKinds: ['savings', 'current', 'credit_card'] },
  { id: 'indusind', name: 'IndusInd Bank', shortName: 'IndusInd', aaFipId: 'INDUSIND-FIP', aaSupported: true, defaultKinds: ['savings', 'current', 'credit_card'] },
  { id: 'bob', name: 'Bank of Baroda', shortName: 'BoB', aaFipId: 'BOB-FIP', aaSupported: true, defaultKinds: ['savings', 'current'] },
  { id: 'pnb', name: 'Punjab National Bank', shortName: 'PNB', aaFipId: 'PNB-FIP', aaSupported: true, defaultKinds: ['savings', 'current'] },
  { id: 'canara', name: 'Canara Bank', shortName: 'Canara', aaFipId: 'CANARA-FIP', aaSupported: true, defaultKinds: ['savings', 'current'] },
  { id: 'federal', name: 'Federal Bank', shortName: 'Federal', aaFipId: 'FEDERAL-FIP', aaSupported: true, defaultKinds: ['savings', 'current'] },
  { id: 'yes', name: 'YES Bank', shortName: 'YES Bank', aaFipId: 'YESB-FIP', aaSupported: true, defaultKinds: ['savings', 'current', 'credit_card'] },
];

export type KnownPaymentApp = {
  id: string;
  name: string;
  kind: PaymentAppKind;
  packageName: string;
  canHoldStoredValue: boolean;
};

/** Keep in step with ALLOWED_PACKAGES in NotificationSpool.kt: an app missing here never learns which account it pays from. */
export const KNOWN_PAYMENT_APPS: readonly KnownPaymentApp[] = [
  { id: 'gpay', name: 'Google Pay', kind: 'upi_app', packageName: 'com.google.android.apps.nbu.paisa.user', canHoldStoredValue: false },
  { id: 'phonepe', name: 'PhonePe', kind: 'upi_app', packageName: 'com.phonepe.app', canHoldStoredValue: true },
  { id: 'bhim', name: 'BHIM', kind: 'upi_app', packageName: 'in.org.npci.upiapp', canHoldStoredValue: false },
  { id: 'whatsapp_pay', name: 'WhatsApp Pay', kind: 'upi_app', packageName: 'com.whatsapp', canHoldStoredValue: false },
  { id: 'famapp', name: 'FamApp', kind: 'wallet_app', packageName: 'com.fampay.in', canHoldStoredValue: true },
  { id: 'paytm', name: 'Paytm', kind: 'upi_app', packageName: 'net.one97.paytm', canHoldStoredValue: true },
  { id: 'amazon_pay', name: 'Amazon Pay', kind: 'wallet_app', packageName: 'in.amazon.mShop.android.shopping', canHoldStoredValue: true },
  { id: 'mobikwik', name: 'MobiKwik', kind: 'wallet_app', packageName: 'com.mobikwik_new', canHoldStoredValue: true },
  { id: 'freecharge', name: 'Freecharge', kind: 'wallet_app', packageName: 'com.freecharge.android', canHoldStoredValue: true },
  { id: 'payzapp', name: 'PayZapp', kind: 'wallet_app', packageName: 'com.hdfcbank.payzapp', canHoldStoredValue: true },
  { id: 'cred', name: 'CRED', kind: 'upi_app', packageName: 'com.dreamplug.androidapp', canHoldStoredValue: false },
  { id: 'navi', name: 'Navi', kind: 'upi_app', packageName: 'com.naviapp', canHoldStoredValue: false },
  { id: 'super_money', name: 'super.money', kind: 'upi_app', packageName: 'money.super.payments', canHoldStoredValue: false },
  { id: 'sbi_pay', name: 'BHIM SBI Pay', kind: 'upi_app', packageName: 'com.sbi.upi', canHoldStoredValue: false },
  { id: 'bob_upi', name: 'Bank of Baroda UPI', kind: 'upi_app', packageName: 'com.bankofbaroda.upi', canHoldStoredValue: false },
  { id: 'sbi_yono', name: 'YONO SBI', kind: 'net_banking', packageName: 'com.sbi.lotusintouch', canHoldStoredValue: false },
  { id: 'sbi_lite', name: 'YONO Lite SBI', kind: 'net_banking', packageName: 'com.sbi.SBIFreedomPlus', canHoldStoredValue: false },
  { id: 'hdfc_now', name: 'HDFC Bank app', kind: 'net_banking', packageName: 'com.hdfcbank.android.now', canHoldStoredValue: false },
  { id: 'hdfc_old', name: 'HDFC Bank app (old)', kind: 'net_banking', packageName: 'com.snapwork.hdfc', canHoldStoredValue: false },
  { id: 'icici_imobile', name: 'ICICI iMobile', kind: 'net_banking', packageName: 'com.csam.icici.bank.imobile', canHoldStoredValue: false },
  { id: 'axis_app', name: 'Axis Bank app', kind: 'net_banking', packageName: 'com.axis.mobile', canHoldStoredValue: false },
  { id: 'kotak_app', name: 'Kotak Bank app', kind: 'net_banking', packageName: 'com.kotak811mobilebankingapp.instantsavingsupiscanandpayrecharge', canHoldStoredValue: false },
  { id: 'kotak_old', name: 'Kotak Bank app (old)', kind: 'net_banking', packageName: 'com.msf.kbank.mobile', canHoldStoredValue: false },
  { id: 'idfc_app', name: 'IDFC FIRST Bank app', kind: 'net_banking', packageName: 'com.idfcfirstbank.optimus', canHoldStoredValue: false },
  { id: 'canara_app', name: 'Canara ai1', kind: 'net_banking', packageName: 'com.canarabank.mobility', canHoldStoredValue: false },
  { id: 'pnb_one', name: 'PNB ONE', kind: 'net_banking', packageName: 'com.Version1', canHoldStoredValue: false },
  { id: 'fedmobile', name: 'FedMobile', kind: 'net_banking', packageName: 'com.fedmobile', canHoldStoredValue: false },
  { id: 'union_app', name: 'Union Bank app', kind: 'net_banking', packageName: 'com.infrasoft.uboi', canHoldStoredValue: false },
  { id: 'indie', name: 'INDIE by IndusInd', kind: 'net_banking', packageName: 'com.indusind.indie', canHoldStoredValue: false },
  { id: 'au_app', name: 'AU 0101', kind: 'net_banking', packageName: 'com.ausmallfinancebank.amb', canHoldStoredValue: false },
];

export function findPaymentAppByPackage(packageName: string | null | undefined): KnownPaymentApp | null {
  if (!packageName) return null;
  const norm = packageName.trim().toLowerCase();
  return KNOWN_PAYMENT_APPS.find((a) => a.packageName.toLowerCase() === norm) ?? null;
}

export function findPaymentAppByName(name: string | null | undefined): KnownPaymentApp | null {
  if (!name) return null;
  const norm = name.trim().toLowerCase();
  return KNOWN_PAYMENT_APPS.find((a) => a.name.toLowerCase() === norm) ?? null;
}
