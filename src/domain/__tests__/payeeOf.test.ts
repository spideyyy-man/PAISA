import { merchantKeyOf, payeeOf } from '../transactions/merchantMemory';

test.each([
  ['UPI-RAMESH KIRANA-Q12345@YBL-YESB0YBLUPI-612345678901-UPI', 'RAMESH KIRANA'],
  ['TO TRANSFER-UPI/DR/612345678901/RAMESH K/YESB/q1@ybl/Payment', 'RAMESH K'],
  ['UPI/P2A/612345678901/RAVI KUMAR/YES BANK/UPI', 'RAVI KUMAR'],
  ['IMPS-612345678901-ASHA RAO-HDFC-XXXX1234-RENT', 'ASHA RAO'],
  ['NEFT CR-HDFC0001234-ACME PAYROLL-SALARY-N123456789', 'ACME PAYROLL'],
  // The part after the reference is the payer's own note, never a name.
  ['UPI/612345678901/lunch/ramesh@ybl/YES BANK', 'ramesh@ybl'],
  ['MMT/IMPS/612345678901/rent/ASHA/HDFC', 'MMT/IMPS/612345678901/rent/ASHA/HDFC'],
  ['UPI/612345678901/612345678902', 'UPI/612345678901/612345678902'],
  ['Swiggy', 'Swiggy'],
  ['A-B Stores', 'A-B Stores'],
])('%s is paid to %s', (narration, payee) => expect(payeeOf(narration)).toBe(payee));

test('a payee has one key, whatever the reference', () => {
  expect(merchantKeyOf('UPI-RAMESH KIRANA-Q1@YBL-YESB0YBLUPI-612345678901-UPI')).toBe(merchantKeyOf('ramesh  kirana'));
});
