import { extractReference, parseBankSmsObservation, parseNotificationObservation } from '../connectivity/observationParsers';
import { parseReceiptText } from '../connectivity/receiptParser';
import type { LocalDate } from '../dates/localDate';
import { decideMatch, type EvidenceProbe } from '../matching/matchScore';
import type { Paise } from '../money/paise';
import { looksLikeOwnMoney } from '../transactions/autoFile';
import { merchantKeyOf } from '../transactions/merchantMemory';

const sms = (body: string) => parseBankSmsObservation({ body });

describe('bank message wording', () => {
  // Wording follows public SMS samples; numbers and names are invented.
  test.each([
    ['ICICI card', 'INR 500.00 spent using ICICI Bank Card XX5678 on 05-Nov-26 on SWIGGY. Avl Limit: INR 50,000.00. If not you, call 1800 2662', 50000, 'debit', '5678', 'SWIGGY'],
    ['HDFC card', 'Rs.500 spent on HDFC Bank Card x1234 at ZOMATO on 2026-11-05:10:20:30. Not you? To Block & Reissue Call 18002586161', 50000, 'debit', '1234', 'ZOMATO'],
    ['SBI card', 'Rs.250.00 spent on your SBI Credit Card ending with 1234 at AMAZON on 05/11/26.', 25000, 'debit', '1234', 'AMAZON'],
    ['Axis card', 'Spent INR 300\nAxis Bank Card no. XX4321\n05-11-26 10:20:30 IST\nSWIGGY\nAvl Limit: INR 1000\nNot you? SMS BLOCK 4321 to 919951860002', 30000, 'debit', '4321', 'SWIGGY'],
    ['Axis UPI', 'INR 100.00 debited\nA/c no. XX1234\n05-11-26, 10:20:30\nUPI/P2M/123456789012/CHAI POINT\nNot you? SMS BLOCKUPI Cust ID to 919951860002', 10000, 'debit', '1234', 'CHAI POINT'],
    ['ICICI UPI', 'ICICI Bank Acct XX123 debited for Rs 99.00 on 05-Nov-26; SWIGGY credited. UPI:543210987654. Call 18002662 for dispute. SMS BLOCK 123 to 9215676766.', 9900, 'debit', '123', 'SWIGGY'],
    ['HDFC UPI', 'Sent Rs.80.00\nFrom HDFC Bank A/C *1234\nTo CAFE COFFEE DAY\nOn 05/11/26\nRef 612345678901\nNot You?\nCall 18002586161', 8000, 'debit', '1234', 'CAFE COFFEE DAY'],
    ['Canara debit', 'Acct XXX123 Dr. INR 260.00 on 05-11-26 to shop@ybl. UPI Ref 612345678901', 26000, 'debit', '123', 'shop@ybl'],
    ['Canara credit', 'A/c XX123 Cr INR 1,00,000.00 on 05-11 by NEFT', 10000000, 'credit', '123', null],
    ['Bank of Baroda', 'Rs.80.00 Dr. from A/C XXXXXX1234 and Cr. to shop@ybl. Ref:612345678901.', 8000, 'debit', '1234', 'shop@ybl'],
    ['Union Bank', 'A/c *1234 Debited for Rs:100.00 on 05-11-2026 by Mob Bk ref no 612345678901 Avl Bal Rs:900.00.', 10000, 'debit', '1234', null],
    ['Federal', 'SHOP has received Rs 21.00 from your A/c XX1234 via UPI.', 2100, 'debit', '1234', null],
    ['HDFC success', 'Payment Successful! Rs. 80.00 from A/c XX1234 to SHOP. HDFC Bank', 8000, 'debit', '1234', 'SHOP'],
    ['SBI debit card', 'Thank you for using your SBI Debit Card ending 1234 for a purchase worth Rs500.0 on POS 123456 at SHOP NAME txn# 123', 50000, 'debit', '1234', 'SHOP NAME'],
    ['HDFC credit', 'Rs. 500.00 credited to a/c **1234 on 05-11-26 by a/c linked to VPA rahul@okaxis (UPI Ref No 612345678901)', 50000, 'credit', '1234', 'rahul@okaxis'],
    ['IDFC autopay', 'Your A/C XX1234 is debited by INR 199.00 on 05/11/26 for NETFLIX autopay', 19900, 'debit', '1234', 'NETFLIX'],
    ['loan paid out', 'Loan amount of Rs 50,000 credited to A/c XX1234', 5000000, 'credit', '1234', null],
    ['loan EMI', 'Rs 5,000 debited from A/c XX1234 towards Loan EMI', 500000, 'debit', '1234', 'Loan EMI'],
    ['paid request', 'Rs 500 debited from A/c XX1234 to Rahul for payment request', 50000, 'debit', '1234', 'Rahul'],
    ['loan EMI, two accounts', 'Your EMI of Rs 5,000 for loan a/c XX9999 has been debited from A/c XX1234', 500000, 'debit', '1234', null],
    ['credit, two accounts', 'Rs 500 from a/c XX9999 credited to A/c XX1234', 50000, 'credit', '1234', null],
    ['payer in an account', 'You have received Rs 100.00 from ASHA in A/c XX1234', 10000, 'credit', '1234', 'ASHA'],
    ['payee before a reference', 'Rs 100 debited from A/c XX1234 and credited to Ramesh Kumar (UPI Ref no 612345678901)', 10000, 'debit', '1234', 'Ramesh Kumar'],
    ['autopay for a shop', 'Rs 199 debited from A/c XX1234 towards Autopay for SPOTIFY', 19900, 'debit', '1234', 'SPOTIFY'],
    ['long mask', 'Rs 5 debited from A/c XX123456', 500, 'debit', '3456', null],
  ] as const)('%s', (_bank, body, amountPaise, direction, accountHintLast4, merchant) => {
    expect(sms(body)).toMatchObject({ amountPaise, direction, status: 'completed', accountHintLast4, merchant });
  });

  test.each([
    'Payment request of INR 500.00 from merchant@upi. Ignore if already paid.',
    'Bill of ₹1,240 is due. Paid already? Ignore',
    'Convert Rs.3619 spent on your card to SmartEMI. Click',
    'Your electricity bill payment of Rs 1,240 is pending. Pay now',
    'Rahul Sharma has sent you a payment request of Rs 500',
    'Rahul sent you a request for ₹500',
    'You received a collect request of ₹500 from Rahul',
    'You have received a payment request of Rs 500 from Rahul. On approving, Rs 500 will be debited from your A/c XX1234',
    'Pre-approved loan! Rs 2,00,000 can be credited to your A/c XX1234 instantly',
    'Get a personal loan of Rs 5,00,000 credited to your account in 10 seconds',
    'You have not paid your electricity bill of Rs 1,240',
    'Reminder: Rs 500 to be paid to Rahul',
    'Payment of Rs 1,240 not received for your card',
  ])('not a payment: %s', (body) => {
    expect(sms(body).direction).toBeNull();
  });

  test.each([
    ['Rs.500.00 debited from A/c XX1234. If transaction failed, amount will be reversed in 3 days', 'debit', 'completed'],
    ['Rs.499 debited from A/c XX1111. If a payment of Rs.500 failed, call us', 'debit', 'completed'],
    ['Rs.500 debited from A/c XX1234 to X Store. Payment failed? Call us', 'debit', 'completed'],
    ['Rs 1,000 debited. Payment initiated by you is successful', 'debit', 'completed'],
    ['Rs 5 debited from A/c XX1111 towards processing fee', 'debit', 'completed'],
    ['Avl Bal INR 4,000 Cr. INR 500 debited from A/c XX1111', 'debit', 'completed'],
    ['Rs 500 reversed to your A/c for failed UPI txn', 'credit', 'reversed'],
    ['Payment of Rs. 450 failed', 'debit', 'failed'],
    ['Rs 450 could not be debited from A/c XX1111', 'debit', 'failed'],
    ['Cash deposit of Rs 5000 in A/c XX1234', 'credit', 'unknown'],
    ['Security deposit of Rs 5000 paid from A/c XX1234', 'debit', 'completed'],
    ['Purchase of Rs 500 at Amazon: use OTP 123456', 'debit', 'unknown'],
    ['Asha sent ₹500 to your bank account', 'credit', 'completed'],
  ])('%s', (body, direction, status) => {
    expect(sms(body)).toMatchObject({ direction, status });
  });
});

test.each([
  ['UPI ID: bluetokai@okaxis\nUPI transaction ID: 612398765432', '612398765432'],
  ['to Refreshment Corner', null],
  ['Refrigerator repair', null],
  ['UPI ID sharmatea12@ybl', null],
  ['UPI ID 9876543210@paytm', null],
  ['UPI Reference No. 612398765432', '612398765432'],
  ['UTR Number: 612398765432', '612398765432'],
  ['UPI Ref. No: 612398765432', '612398765432'],
  ['UPI: 612398765432', '612398765432'],
  ['IMPS/612398765432', '612398765432'],
  ['credited from VPA john.doe@oksbi (UPI 612398765432)', '612398765432'],
  ['reversal of UPI txn 612398765432', '612398765432'],
  ['paid by UPI 919876543210@paytm', null],
  ['Transaction ID T261115123456\nUTR: 612398765432', '612398765432'],
])('reference in %j', (text, reference) => {
  expect(extractReference(text)).toBe(reference);
});

test.each([
  ['Paid ₹40 to Chai Point', 'Paid from State Bank of India', 'Chai Point'],
  ['₹40.00 paid to Chai Point', 'Using HDFC Bank **1234', 'Chai Point'],
  ['Chai Point', 'Paid ₹40 using HDFC Bank 1234', 'Chai Point'],
  ['Payment sent', '₹40 debited', null],
  ['Rahul paid you ₹500', 'Tap to view', 'Rahul'],
  ['Received ₹200', 'from Asha Kumar in your bank account', 'Asha Kumar'],
  ['Received ₹200', 'from RAVI KUMAR in your account', 'RAVI KUMAR'],
  ['Your refund', 'Refund of ₹499 initiated', null],
  ['Payment declined', '₹499 declined due to insufficient balance', null],
])('app alert %s names %s', (title, body, merchant) => {
  expect(parseNotificationObservation({ packageName: 'com.phonepe.app', title, body }).merchant).toBe(merchant);
});

test('a bare number is never a remembered merchant, and withdrawn cash is never spending', () => {
  expect(merchantKeyOf('9215676766')).toBeNull();
  expect(merchantKeyOf('चाय')).toBe('चाय');
  expect(looksLikeOwnMoney('Rs. 2000 withdrawn from A/c XX1111', 'savings', 'debit')).toBe(true);
});

test.each(['ATW-512967XXXXXX1234-S1ANMU22-MUMBAI', 'NWD-512967XXXXXX1234-S1ANMU22-MUMBAI', 'CC 000512967XXXXXX1234 AUTOPAY SI-TAD', 'CASH WDL 12345', 'UPI/CREDCLUB/123', 'IB BILLPAY DR-HDFCPE-512967XXXXXX1234'])(
  'statement row %s is the user’s own money, not spending',
  (row) => expect(looksLikeOwnMoney(row, 'savings', 'debit')).toBe(true),
);

test.each(['UPI-SWIGGY-SWIGGY@YBL', 'POS 512967XXXXXX1234 CROMA', 'BILLPAY AIRTEL', 'ACC BUILDERS'])('statement row %s is spending', (row) =>
  expect(looksLikeOwnMoney(row, 'savings', 'debit')).toBe(false),
);

test('a statement reference padded with zeros is the same payment, whatever it was renamed to', () => {
  const row = (reference: string): EvidenceProbe => ({ amount: 50000 as Paise, direction: 'debit', localDate: '2026-11-15' as LocalDate, reference, accountId: 'a', merchant: 'UPI-RAHUL' });
  const recorded = { id: 't', type: 'expense' as const, amount: 50000 as Paise, localDate: '2026-11-15' as LocalDate, reference: '612345678901', accountIds: ['a'], description: 'Rent', hasEvidenceFromSameSource: false };
  expect(decideMatch(row('0000612345678901'), [recorded])).toEqual({ kind: 'auto_link', transactionId: 't' });
  expect(decideMatch(row('0000612345678902'), [recorded]).kind).toBe('unmatched');
  // All zeros is no reference at all.
  expect(decideMatch(row('000000000000'), [recorded]).kind).toBe('review');
});

describe('receipts', () => {
  const today = '2027-01-02' as LocalDate;

  test.each([
    ['10:30 AM, 15 Nov\nPaid ₹5', '2026-11-15'],
    ['15 Nov, 10 AM\nPaid ₹5', '2026-11-15'],
    ['Paid ₹5 on 15Nov26', '2026-11-15'],
    ['Policy valid till 31 Dec 2027\nPaid ₹5 on 15 Nov 2026', '2026-11-15'],
    ['Paid ₹5 on 31 Dec', '2026-12-31'],
    ['Bill due 20 Nov 2026\nPaid ₹899 to Airtel\n18 Nov 2026', '2026-11-18'],
    ['Paid ₹899 on 18 Nov 2026, next due 20 Nov 2026', '2026-11-18'],
    ['Paid ₹899\nDue 20 Nov 2026', '2026-11-20'],
    ['Paid ₹5', null],
  ])('date in %j', (text, date) => {
    expect(parseReceiptText(text, today).localDate).toBe(date);
  });

  test.each([
    ['Paid ₹5 to Cafe Online Store', 'Cafe Online Store'],
    ['Paid ₹5 to Blue Onion Kitchen', 'Blue Onion Kitchen'],
    ['Paid ₹5 to Shree Attar House', 'Shree Attar House'],
    ['Paid ₹5 to Dr. Mehta Clinic', 'Dr. Mehta Clinic'],
    ['₹5 paid\nto M/s Ravi Traders\nfrom HDFC Bank 1234', 'M/s Ravi Traders'],
    ['₹5 credited to HDFC Bank 1234 from Priya Sharma', 'Priya Sharma'],
    ['To: Blue Tokai\n₹5', 'Blue Tokai'],
  ])('name in %j', (text, merchant) => {
    expect(parseReceiptText(text).merchant).toBe(merchant);
  });

  test('the account shown is the user’s own side, and GST lines are not the amount', () => {
    expect(parseReceiptText('Paid to\nRavi Kumar\nXXXXXXXX4321\n₹500\nDebited from\nXXXXXXXX1234')).toMatchObject({ direction: 'debit', accountHintLast4: '1234' });
    expect(parseReceiptText('Received from\nRavi Kumar\nXXXXXXXX4321\n₹500\nCredited to\nXXXXXXXX1234')).toMatchObject({ direction: 'credit', accountHintLast4: '1234' });
    expect(parseReceiptText('Bill total ₹1,250\nCGST ₹30\nSGST ₹30\nAmount paid ₹1,250')).toMatchObject({ amountPaise: 125000, ambiguousAmount: false });
  });

  test('a heading above the amount gives the direction; both headings, or none, do not', () => {
    expect(parseReceiptText('To BLUE TOKAI\n₹500\nCompleted\nFrom: ARUN').direction).toBe('debit');
    expect(parseReceiptText('From PRIYA SHARMA\n₹500\nCompleted\nTo: ARUN').direction).toBe('credit');
    expect(parseReceiptText('To A\nFrom B\n₹500').direction).toBeNull();
    // A note that contradicts the heading leaves it to the user; the amount's own line does not.
    expect(parseReceiptText('To BLUE TOKAI\n₹500\nRefund for tickets\nCompleted').direction).toBeNull();
    expect(parseReceiptText('From HDFC Bank 1234\nPaid ₹500 to X').direction).toBe('debit');
  });

  test('a lone To or From line below the amount gives the direction, unless it names the user’s own bank', () => {
    expect(parseReceiptText('Payment successful\n₹500\nTo Zomato').direction).toBe('debit');
    expect(parseReceiptText('Payment successful\n₹500\nFrom Priya').direction).toBe('credit');
    expect(parseReceiptText('Payment successful\n₹500\nTo A\nFrom B').direction).toBeNull();
    expect(parseReceiptText('Payment successful\n₹500\nFrom HDFC Bank 1234').direction).toBeNull();
  });

  test('only the payment itself expiring is a failure', () => {
    expect(parseReceiptText('Paid ₹99 to Jio\nPlan expired on 12 Nov 2026\nSuccessful').status).toBe('completed');
    expect(parseReceiptText('Payment request of ₹99 expired').status).toBe('failed');
    expect(parseReceiptText('₹99 to Jio\nExpired').status).toBe('failed');
  });

  test('small print does not decide the status', () => {
    expect(parseReceiptText('Payment successful\nPaid ₹500\nIn case of failed transaction the amount is refunded')).toMatchObject({ status: 'completed', direction: 'debit' });
    expect(parseReceiptText('Paid ₹500 to X\nProcessing fee ₹5\nPayment successful')).toMatchObject({ status: 'completed', amountPaise: 50000 });
    expect(parseReceiptText('Payment of ₹500 to Shop failed, amount if debited will be refunded').status).toBe('failed');
    expect(parseReceiptText('Payment of ₹500 failed on 5 May 2026').status).toBe('failed');
  });

  test('amounts: no currency sign, a lone fee-like line, and a cashback line under the payment', () => {
    expect(parseReceiptText('A/C X1234 debited by 500.0 on date 15Nov26 trf to ZOMATO Refno 612398765432').amountPaise).toBe(50000);
    expect(parseReceiptText('Paid ₹500 for Tax 2026')).toMatchObject({ amountPaise: 50000, accountHintLast4: null });
    expect(parseReceiptText('Paid ₹450.00 to Zomato\nYou received ₹20 cashback')).toMatchObject({ amountPaise: 45000, ambiguousAmount: false });
  });
});
