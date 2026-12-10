import { useCallback, useMemo, useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { DATE_FORMATS, type ColumnMapping, type DateFormat } from '../../domain/import/statement';
import { formatLocalDate, type LocalDate } from '../../domain/dates/localDate';
import type { AppError } from '../../domain/errors';
import { parsePaise, type Paise } from '../../domain/money/paise';
import type { ImportBatch } from '../../application/ports/repositories';
import type { FileInspection, ImportPreview, RowAction } from '../../application/use-cases/imports';
import { err, type Result } from '../../shared/result';
import {
  Banner, Button, Card, Checkbox, colors, DateField, EmptyState, ErrorState, ListRow, MoneyText, Screen, ScreenHeader, SectionHeader,
  Segmented, SelectField, SkeletonRows, space, TextField, type,
} from '../../design-system';
import { nextNonce, type AppScreen } from '../../app/navigation/routes';
import { pickFile, pickPdf } from '../../app/sessionController';
import { paisaAndroid } from '../../../modules/paisa-android';
import { pdfTextToStatementTable, tableToCsv } from '../../domain/import/pdfStatement';
import { useServices } from '../../app/state/session';
import { useQuery } from '../../app/useQuery';
import { useSubmit } from '../../app/useSubmit';
import { moneyError } from '../shared/moneyError';

type AmountKind = 'signed' | 'split' | 'dr_cr';

function guessIndex(cols: string[], pattern: RegExp, fallback: number): number {
  const idx = cols.findIndex((c) => pattern.test(c));
  return idx >= 0 ? idx : Math.min(fallback, Math.max(0, cols.length - 1));
}

function guessOptional(cols: string[], pattern: RegExp): string {
  const idx = cols.findIndex((c) => pattern.test(c));
  return idx >= 0 ? String(idx) : 'none';
}

/** S83–S86 / P-29, P-30, P-31. Statement CSV selection, column mapping, row preview and atomic import. */
export function ImportStatementScreen({ navigation, route }: AppScreen<'ImportStatement'>) {
  const services = useServices();
  const { state, refetch } = useQuery(() => services.accounts.listWithBalances(), ['accounts']);

  const [step, setStep] = useState<'map' | 'preview' | 'done'>('map');
  const [accountId, setAccountId] = useState<string | null>(route.params?.accountId ?? null);
  const [file, setFile] = useState<{ name: string; text: string; size: number } | null>(null);
  const [hasHeader, setHasHeader] = useState(true);
  const [inspection, setInspection] = useState<FileInspection | null>(null);
  const [pickError, setPickError] = useState<string | null>(null);
  const [pdf, setPdf] = useState<{ name: string; uri: string } | null>(null);
  const [pdfPassword, setPdfPassword] = useState('');
  const [pdfLocked, setPdfLocked] = useState<'password_required' | 'wrong_password' | null>(null);
  const [pdfNote, setPdfNote] = useState<string | null>(null);

  const [dateCol, setDateCol] = useState('0');
  const [descCol, setDescCol] = useState('1');
  const [amountKind, setAmountKind] = useState<AmountKind>('signed');
  const [signedCol, setSignedCol] = useState('2');
  const [invertSigned, setInvertSigned] = useState(false);
  const [debitCol, setDebitCol] = useState('2');
  const [creditCol, setCreditCol] = useState('3');
  const [typeCol, setTypeCol] = useState('3');
  const [refCol, setRefCol] = useState('none');
  const [balCol, setBalCol] = useState('none');
  const [dateFormat, setDateFormat] = useState<DateFormat>('DD/MM/YYYY');

  const [previewData, setPreviewData] = useState<ImportPreview | null>(null);
  const [actions, setActions] = useState<Record<string, RowAction>>({});
  const [closingBalance, setClosingBalance] = useState('');
  const [closingDate, setClosingDate] = useState<LocalDate>(() => services.summaries.today());
  const [closingError, setClosingError] = useState<string | null>(null);
  const [committed, setCommitted] = useState<ImportBatch | null>(null);

  const activeAccounts = useMemo(() => (state.status === 'ready' && state.data.ok ? state.data.value.accounts : []), [state]);
  const resolvedAccountId = accountId ?? activeAccounts[0]?.id ?? null;

  const applyInspection = useCallback(
    async (nextFile: { name: string; text: string; size: number }, header: boolean, targetAccount: string | null) => {
      const res = services.imports.inspect(nextFile.text, header);
      if (!res.ok) {
        setPickError(res.error.message);
        setInspection(null);
        return;
      }
      setPickError(null);
      const info = res.value;
      setInspection(info);

      if (targetAccount) {
        const saved = await services.imports.savedMapping(targetAccount);
        if (saved && saved.mapping.hasHeader === header) {
          const m = saved.mapping;
          setDateCol(String(m.date));
          setDescCol(String(m.description));
          setRefCol(m.reference !== null ? String(m.reference) : 'none');
          setBalCol(m.balance !== null ? String(m.balance) : 'none');
          setDateFormat(saved.dateFormat);
          setAmountKind(m.amount.kind);
          if (m.amount.kind === 'signed') {
            setSignedCol(String(m.amount.column));
            setInvertSigned(m.amount.invert);
          } else if (m.amount.kind === 'split') {
            setDebitCol(String(m.amount.debit));
            setCreditCol(String(m.amount.credit));
          } else {
            setSignedCol(String(m.amount.column));
            setTypeCol(String(m.amount.typeColumn));
          }
          return;
        }
      }

      const cols = info.columns;
      setDateCol(String(guessIndex(cols, /date/i, 0)));
      setDescCol(String(guessIndex(cols, /narrat|desc|partic|remark|detail/i, 1)));
      const wIdx = cols.findIndex((c) => /withdraw|debit/i.test(c));
      const dIdx = cols.findIndex((c) => /deposit|credit/i.test(c));
      if (wIdx >= 0 && dIdx >= 0 && wIdx !== dIdx) {
        setAmountKind('split');
        setDebitCol(String(wIdx));
        setCreditCol(String(dIdx));
      } else {
        setSignedCol(String(guessIndex(cols, /amount|amt|value/i, 2)));
        setDebitCol(String(guessIndex(cols, /withdraw|debit/i, 2)));
        setCreditCol(String(guessIndex(cols, /deposit|credit/i, Math.min(3, cols.length - 1))));
        setTypeCol(String(guessIndex(cols, /dr.*cr|cr.*dr|type/i, Math.min(3, cols.length - 1))));
      }
      setRefCol(guessOptional(cols, /ref|utr|chq|cheque|txn/i));
      setBalCol(guessOptional(cols, /bal/i));
    },
    [services.imports],
  );

  const handlePickFile = async () => {
    setPickError(null);
    try {
      const picked = await pickFile('csv');
      if (!picked) return;
      setFile(picked);
      await applyInspection(picked, hasHeader, resolvedAccountId);
    } catch (e) {
      setPickError(e instanceof Error ? e.message : 'Could not read that CSV file.');
    }
  };

  /** PDF → text on the phone → the same five-column table the CSV importer maps, previews and commits. */
  const readPdf = async (p: { name: string; uri: string }, password: string | null) => {
    setPickError(null);
    setPdfNote(null);
    const r = await paisaAndroid.extractPdfText(p.uri, password);
    if (r.status === 'password_required' || r.status === 'wrong_password') {
      setPdfLocked(r.status);
      return;
    }
    setPdfLocked(null);
    setPdfPassword('');
    if (r.status === 'too_large') return setPickError('This PDF is too large (limit 20 MB and 200 pages).');
    if (r.status !== 'ok') return setPickError('Could not read this PDF. Scanned (image-only) statements are not supported; download the e-statement from net banking instead.');
    const table = pdfTextToStatementTable(r.text);
    if (!table) return setPickError('No transaction rows were found in this PDF. Try the CSV or Excel→CSV export from net banking.');
    const csv = tableToCsv(table);
    const asFile = { name: p.name, text: csv, size: csv.length };
    setHasHeader(true);
    setFile(asFile);
    await applyInspection(asFile, true, null);
    // The converted table always has this layout; the date format is detected and can still be changed.
    setDateCol('0');
    setDescCol('1');
    setAmountKind('split');
    setDebitCol('2');
    setCreditCol('3');
    setRefCol('none');
    setBalCol('4');
    setDateFormat(table.dateFormat);
    const notes = [
      table.dateFormatAmbiguous ? `Dates could be day-first or month-first; ${table.dateFormat} was chosen — check the preview dates.` : null,
      table.unresolved ? `${table.unresolved} row${table.unresolved === 1 ? '' : 's'} had no Dr/Cr marker or balance to tell money in from out; ${table.unresolved === 1 ? 'it shows' : 'they show'} as errors in the preview so nothing is guessed.` : null,
    ].filter(Boolean);
    setPdfNote(notes.length ? notes.join(' ') : null);
  };

  const handlePickPdf = async () => {
    setPickError(null);
    try {
      const picked = await pickPdf();
      if (!picked) return;
      setPdf(picked);
      await readPdf(picked, null);
    } catch (e) {
      setPickError(e instanceof Error ? e.message : 'Could not open that PDF.');
    }
  };

  const buildMapping = useCallback((): ColumnMapping => {
    const amount: ColumnMapping['amount'] =
      amountKind === 'split'
        ? { kind: 'split', debit: Number(debitCol), credit: Number(creditCol) }
        : amountKind === 'dr_cr'
          ? { kind: 'dr_cr', column: Number(signedCol), typeColumn: Number(typeCol) }
          : { kind: 'signed', column: Number(signedCol), invert: invertSigned };
    return {
      hasHeader,
      date: Number(dateCol),
      description: Number(descCol),
      amount,
      reference: refCol === 'none' ? null : Number(refCol),
      balance: balCol === 'none' ? null : Number(balCol),
    };
  }, [amountKind, balCol, creditCol, dateCol, debitCol, descCol, hasHeader, invertSigned, refCol, signedCol, typeCol]);

  const previewAction = useCallback(async (): Promise<Result<ImportPreview, AppError>> => {
    if (!resolvedAccountId) return err({ code: 'validation', message: 'Choose an account.', fieldErrors: { accountId: 'Choose an account.' } });
    if (!file) return err({ code: 'validation', message: 'Choose a CSV statement file first.', fieldErrors: { file: 'Choose a CSV statement file first.' } });
    return services.imports.preview({
      accountId: resolvedAccountId,
      fileName: file.name,
      fileText: file.text,
      mapping: buildMapping(),
      dateFormat,
    });
  }, [buildMapping, dateFormat, file, resolvedAccountId, services.imports]);

  const previewSub = useSubmit(
    previewAction,
    (p) => {
      setPreviewData(p);
      setActions({});
      if (p.period?.end) setClosingDate(p.period.end);
      setStep('preview');
    },
    100,
  );

  const commitAction = useCallback(async (): Promise<Result<ImportBatch, AppError>> => {
    setClosingError(null);
    if (!resolvedAccountId || !file || !previewData) return err({ code: 'validation', message: 'Preview the file first.', fieldErrors: {} });
    let parsedClosing: Paise | null = null;
    if (closingBalance.trim()) {
      const p = parsePaise(closingBalance.trim(), { allowNegative: true });
      if (!p.ok) {
        const msg = moneyError(p.error);
        setClosingError(msg);
        return err({ code: 'validation', message: msg, fieldErrors: { closingBalance: msg } });
      }
      parsedClosing = p.value;
    }
    return services.imports.commit({
      accountId: resolvedAccountId,
      fileName: file.name,
      fileText: file.text,
      mapping: buildMapping(),
      dateFormat,
      actions,
      statement: {
        periodStart: previewData.period?.start ?? null,
        periodEnd: closingDate,
        closingBalance: parsedClosing,
      },
    });
  }, [actions, buildMapping, closingBalance, closingDate, dateFormat, file, previewData, resolvedAccountId, services.imports]);

  const commitSub = useSubmit(
    commitAction,
    (batch) => {
      setCommitted(batch);
      setStep('done');
    },
    150,
  );

  if (state.status === 'loading') return <Screen><SkeletonRows count={5} /></Screen>;
  if (state.status === 'error') {
    return (
      <Screen>
        <ScreenHeader title="Import a statement" onBack={navigation.goBack} />
        <ErrorState message={state.message} onRetry={refetch} />
      </Screen>
    );
  }
  if (!state.data.ok) {
    return (
      <Screen>
        <ScreenHeader title="Import a statement" onBack={navigation.goBack} />
        <ErrorState message={state.data.error.message} onRetry={refetch} />
      </Screen>
    );
  }
  if (activeAccounts.length === 0) {
    return (
      <Screen>
        <ScreenHeader title="Import a statement" onBack={navigation.goBack} />
        <EmptyState
          icon="landmark"
          title="Add an account first"
          body="Statements belong to a bank, wallet or card account. Create the account in Paisa before importing its CSV statement."
          action="Add account"
          onAction={() => navigation.navigate('AccountForm')}
        />
      </Screen>
    );
  }

  if (step === 'done' && committed) {
    return (
      <Screen
        footer={
          <>
            {committed.reviewCount > 0 ? (
              <Button
                label="Open transactions needing attention"
                icon="list-checks"
                onPress={() =>
                  navigation.navigate('MainTabs', {
                    screen: 'Transactions',
                    params: {
                      nonce: nextNonce(),
                      filters: { types: ['unclassified_incoming', 'unclassified_outgoing'], accountIds: [committed.accountId], label: 'Needs your attention' },
                    },
                  })
                }
              />
            ) : null}
            <Button
              label="View transactions"
              variant={committed.reviewCount > 0 ? 'secondary' : 'primary'}
              onPress={() => navigation.navigate('MainTabs', { screen: 'Transactions', params: { filters: { accountIds: [committed.accountId], label: previewData?.accountName ?? 'Imported' }, nonce: nextNonce() } })}
            />
            <Button label="Done" variant="ghost" onPress={navigation.goBack} />
          </>
        }
      >
        <ScreenHeader title="Statement imported" onBack={navigation.goBack} />
        <Banner tone="info" icon="circle-check" text={`${committed.fileName} was imported safely in one transaction.`} />
        <Card style={styles.summaryCard}>
          <ListRow icon="plus" title={`${committed.createdCount} new transaction${committed.createdCount === 1 ? '' : 's'} created`} detail="Categorised as Uncategorised until you edit them" />
          <ListRow icon="check" title={`${committed.linkedCount} exact match${committed.linkedCount === 1 ? '' : 'es'} linked`} detail="Matched by reference, amount and account" />
          <ListRow icon="circle-help" title={`${committed.reviewCount} appear in Transactions as Unassigned`} detail="Tap them to assign an account or category" />
          {committed.duplicateCount > 0 ? <ListRow icon="copy" title={`${committed.duplicateCount} already imported`} detail="Skipped automatically so re-imports never double count" /> : null}
        </Card>
      </Screen>
    );
  }

  if (step === 'preview' && previewData) {
    return (
      <Screen
        footer={
          <>
            <Button label="Import statement" icon="check" onPress={commitSub.submit} loading={commitSub.busy} success={commitSub.success} />
            <Button label="Back to column mapping" variant="ghost" onPress={() => setStep('map')} />
          </>
        }
      >
        <ScreenHeader title="Import preview" subtitle={`${previewData.accountName} · ${file?.name ?? ''}`} onBack={() => setStep('map')} />
        {previewData.alreadyImportedAt ? (
          <Banner tone="warning" text={`This exact file was already imported on ${new Date(previewData.alreadyImportedAt).toLocaleDateString('en-IN')}. Already-imported rows are skipped automatically.`} />
        ) : null}
        <Card style={styles.countsGrid}>
          <Text style={type.bodyMedium}>{previewData.counts.total} rows checked</Text>
          <Text style={type.caption}>
            {previewData.counts.new} new · {previewData.counts.auto_link} exact match · {previewData.counts.duplicate} possible duplicate · {previewData.counts.already_imported} already imported · {previewData.counts.error} error
          </Text>
          {previewData.period ? <Text style={type.caption}>Period: {formatLocalDate(previewData.period.start)} – {formatLocalDate(previewData.period.end)}</Text> : null}
        </Card>

        <SectionHeader title="Reconcile closing balance (optional)" />
        <Card style={styles.reconBox}>
          <Text style={type.caption}>Enter the closing balance printed on this statement to check Paisa’s calculated balance at the same time.</Text>
          <TextField label="Statement closing balance (₹)" value={closingBalance} onChangeText={setClosingBalance} keyboardType="decimal-pad" placeholder="Leave blank to skip" error={closingError} />
          {closingBalance.trim() ? <DateField label="Statement closing date" value={closingDate} onChange={setClosingDate} maximumDate={services.summaries.today()} /> : null}
        </Card>

        {commitSub.formError ? <Banner tone="danger" text={commitSub.formError} /> : null}

        <SectionHeader title="Rows" />
        {previewData.rows.slice(0, 100).map((r) => {
          const chosen = actions[String(r.rowNumber)] ?? r.defaultAction ?? 'review';
          return (
            <Card key={r.rowNumber} style={styles.rowCard}>
              <View style={styles.rowTop}>
                <Text style={[type.bodyMedium, { flex: 1 }]} numberOfLines={2}>
                  #{r.rowNumber} · {r.description}
                </Text>
                {r.amount !== null ? <MoneyText value={r.direction === 'debit' ? (-r.amount as Paise) : r.amount} tone={r.direction === 'debit' ? 'expense' : 'income'} sign="always" /> : null}
              </View>
              {r.localDate ? <Text style={type.caption}>{formatLocalDate(r.localDate)}{r.reference ? ` · Ref ${r.reference}` : ''}</Text> : null}
              {r.kind === 'error' ? <Text style={[type.caption, { color: colors.danger }]}>Row error: {r.error}</Text> : null}
              {r.kind === 'already_imported' ? <Text style={type.caption}>Already imported earlier — will be skipped.</Text> : null}
              {r.kind === 'auto_link' && r.match ? <Text style={[type.caption, { color: colors.lime }]}>Exact reference match with “{r.match.description}” — auto-links safely.</Text> : null}
              {r.kind === 'duplicate' && r.match ? <Text style={[type.caption, { color: colors.warning }]}>Looks like “{r.match.description}” ({formatLocalDate(r.match.localDate)}) — review recommended.</Text> : null}
              {r.kind === 'new' || r.kind === 'duplicate' ? (
                <Segmented<RowAction>
                  label={`Action for row ${r.rowNumber}`}
                  value={chosen}
                  onChange={(a) => setActions((prev) => ({ ...prev, [String(r.rowNumber)]: a }))}
                  options={[
                    { value: 'create', label: 'Create' },
                    { value: 'review', label: 'Review' },
                    { value: 'skip', label: 'Skip' },
                  ]}
                />
              ) : null}
            </Card>
          );
        })}
        {previewData.rows.length > 100 ? <Text style={type.caption}>Showing first 100 of {previewData.rows.length} rows. All rows will be processed according to their default rules.</Text> : null}
      </Screen>
    );
  }

  const colOptions = (inspection?.columns ?? []).map((c, i) => ({ value: String(i), label: `${i + 1}. ${c}` }));
  const optionalColOptions = [{ value: 'none', label: 'Not in this file' }, ...colOptions];

  return (
    <Screen footer={<Button label="Preview rows" arrow="forward" onPress={previewSub.submit} loading={previewSub.busy} disabled={!file || !inspection} />}>
      <ScreenHeader title="Import a statement" onBack={navigation.goBack} />
      <Text style={[type.body, { color: colors.grey }]}>
        Choose your bank or card statement as a CSV or PDF file. It is read on this phone; you preview every row before anything is saved.
      </Text>
      <SelectField
        label="Account"
        value={resolvedAccountId}
        options={activeAccounts.map((a) => ({ value: a.id, label: a.name, icon: a.kind === 'credit_card' ? 'credit-card' : 'landmark' }))}
        onChange={setAccountId}
        error={previewSub.fieldErrors.accountId}
      />
      <Button label={file ? 'Choose a different CSV file' : 'Choose CSV file'} variant={file ? 'secondary' : 'primary'} icon="file-up" onPress={() => void handlePickFile()} />
      <Button label="Choose PDF statement" variant="secondary" icon="file-up" onPress={() => void handlePickPdf()} />
      {pdf && pdfLocked ? (
        <Card style={{ gap: space.sm }}>
          <Text style={type.body}>{pdfLocked === 'wrong_password' ? 'That password did not open the PDF.' : 'This statement is password-protected.'} Banks usually use a mix of your name, date of birth or customer ID — check the email the statement came with.</Text>
          <TextField label="PDF password" value={pdfPassword} onChangeText={setPdfPassword} secure autoCapitalize="none" error={pdfLocked === 'wrong_password' ? 'Wrong password' : null} />
          <Button label="Open PDF" onPress={() => void readPdf(pdf, pdfPassword)} disabled={!pdfPassword} />
        </Card>
      ) : null}
      {pdfNote ? <Banner tone="warning" text={pdfNote} /> : null}
      {file ? <Text style={type.captionMedium}>Selected: {file.name}{inspection ? ` · ${inspection.rowCount} data rows` : ''}</Text> : null}
      {pickError ? <Banner tone="danger" text={pickError} /> : null}

      {file && inspection ? (
        <>
          <Checkbox
            checked={hasHeader}
            onChange={(next) => {
              setHasHeader(next);
              void applyInspection(file, next, resolvedAccountId);
            }}
            label="First row contains column headings"
          />
          <SelectField label="Date column" value={dateCol} options={colOptions} onChange={setDateCol} />
          <SelectField label="Date format" value={dateFormat} options={DATE_FORMATS.map((f) => ({ value: f, label: f }))} onChange={setDateFormat} />
          <SelectField label="Description / narration column" value={descCol} options={colOptions} onChange={setDescCol} />

          <SectionHeader title="Amount columns" />
          <Segmented<AmountKind>
            label="Amount columns"
            value={amountKind}
            onChange={setAmountKind}
            options={[
              { value: 'signed', label: 'One column' },
              { value: 'split', label: 'Debit + Credit' },
              { value: 'dr_cr', label: 'Amount + Dr/Cr' },
            ]}
          />
          {amountKind === 'signed' ? (
            <>
              <SelectField label="Amount column" value={signedCol} options={colOptions} onChange={setSignedCol} />
              <Checkbox checked={invertSigned} onChange={setInvertSigned} label="Purchases / debits are printed as positive numbers" />
            </>
          ) : amountKind === 'split' ? (
            <>
              <SelectField label="Withdrawal / Debit column" value={debitCol} options={colOptions} onChange={setDebitCol} />
              <SelectField label="Deposit / Credit column" value={creditCol} options={colOptions} onChange={setCreditCol} />
            </>
          ) : (
            <>
              <SelectField label="Amount column" value={signedCol} options={colOptions} onChange={setSignedCol} />
              <SelectField label="Dr / Cr indicator column" value={typeCol} options={colOptions} onChange={setTypeCol} />
            </>
          )}

          <SelectField label="Reference / UTR column (optional)" value={refCol} options={optionalColOptions} onChange={setRefCol} />
          <SelectField label="Running balance column (optional)" value={balCol} options={optionalColOptions} onChange={setBalCol} />

          {inspection.sample.length > 0 ? (
            <>
              <SectionHeader title="Sample rows from file" />
              <Card style={{ gap: space.xs }}>
                {inspection.sample.slice(0, 3).map((row, idx) => (
                  <Text key={idx} style={type.caption} numberOfLines={2}>
                    {row.join(' · ')}
                  </Text>
                ))}
              </Card>
            </>
          ) : null}
        </>
      ) : null}
      {previewSub.formError ? <Banner tone="danger" text={previewSub.formError} /> : null}
    </Screen>
  );
}

const styles = StyleSheet.create({
  summaryCard: { gap: space.xs },
  countsGrid: { gap: space.xs },
  reconBox: { gap: space.md },
  rowCard: { gap: space.sm },
  rowTop: { flexDirection: 'row', alignItems: 'flex-start', gap: space.md },
});
