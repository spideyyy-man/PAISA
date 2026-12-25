import { useCallback, useEffect, useMemo, useState } from 'react';
import { BackHandler, StyleSheet, Text, View } from 'react-native';
import { DATE_FORMATS, type ColumnMapping, type DateFormat } from '../../domain/import/statement';
import { formatLocalDate, type LocalDate } from '../../domain/dates/localDate';
import type { AppError } from '../../domain/errors';
import { parsePaise, type Paise } from '../../domain/money/paise';
import type { FileInspection, ImportOutcome, ImportPreview, PreviewRow, RowAction } from '../../application/use-cases/imports';
import { err, type Result } from '../../shared/result';
import {
  amountEcho, Banner, Button, Card, Checkbox, colors, DateField, EmptyState, ErrorState, ListRow, MoneyText, Screen, ScreenHeader, SectionHeader,
  Segmented, SelectField, SkeletonRows, space, TextField, type, useMoney,
} from '../../design-system';
import { nextNonce, type AppScreen } from '../../app/navigation/routes';
import { pickFile, pickPdf } from '../../app/sessionController';
import { paisaAndroid } from '../../../modules/paisa-android';
import { pdfTextToStatementTable, tableToCsv } from '../../domain/import/pdfStatement';
import { usePreferences } from '../../app/state/preferences';
import { useServices } from '../../app/state/session';
import { unwrap, useQuery } from '../../app/useQuery';
import { useSubmit } from '../../app/useSubmit';
import { WaitingRows } from '../review/ReviewScreens';
import { formatInstant } from '../shared/formatInstant';
import { moneyError } from '../shared/moneyError';

type AmountKind = 'signed' | 'split' | 'dr_cr';
type PickedText = { name: string; text: string; size: number };

/** Amounts printed in the file itself stay hidden with the rest: "1,250.00", "450.00 Dr". */
const maskMoney = (cell: string) => (/^\W*[\d,]+\.\d{2}\W*(dr|cr)?\W*$/i.test(cell) ? '••••' : cell);

/** What the user must look at comes first. */
const ROW_ORDER: Record<PreviewRow['kind'], number> = { error: 0, duplicate: 1, new: 2, auto_link: 2, already_imported: 2 };
const PAGE = 100;

/** S83–S86 / P-29, P-30, P-31. Statement CSV selection, column mapping, row preview and atomic import. */
export function ImportStatementScreen({ navigation, route }: AppScreen<'ImportStatement'>) {
  const services = useServices();
  const privacyMode = usePreferences((s) => s.privacyMode);
  const { state, refetch } = useQuery(() => services.accounts.listWithBalances(), ['accounts']);

  const [step, setStep] = useState<'map' | 'preview' | 'done'>('map');
  const [accountId, setAccountId] = useState<string | null>(route.params?.accountId ?? null);
  const [file, setFile] = useState<PickedText | null>(null);
  const [hasHeader, setHasHeader] = useState(true);
  const [inspection, setInspection] = useState<FileInspection | null>(null);
  const [pickError, setPickError] = useState<string | null>(null);
  const [pdf, setPdf] = useState<{ name: string; uri: string } | null>(null);
  const [pdfPassword, setPdfPassword] = useState('');
  const [pdfLocked, setPdfLocked] = useState<'password_required' | 'wrong_password' | null>(null);
  const [reading, setReading] = useState(false);
  const [note, setNote] = useState<string | null>(null);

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
  const [limit, setLimit] = useState(PAGE);
  const [closingBalance, setClosingBalance] = useState('');
  const [closingDate, setClosingDate] = useState<LocalDate>(() => services.summaries.today());
  const [closingError, setClosingError] = useState<string | null>(null);
  const [committed, setCommitted] = useState<ImportOutcome | null>(null);

  const activeAccounts = useMemo(() => (state.status === 'ready' && state.data.ok ? state.data.value.accounts : []), [state]);
  // Which account a file belongs to is asked, never guessed, once there is more than one.
  const resolvedAccountId = accountId ?? (activeAccounts.length === 1 ? activeAccounts[0]!.id : null);

  /** Reuses the columns saved for this account, but only for a file with the same headings. */
  const applySaved = useCallback(
    async (targetAccount: string, header: boolean, { columns, guess, dates }: FileInspection) => {
      const saved = await services.imports.savedMapping(targetAccount);
      const m = saved?.mapping;
      if (!saved || !m || m.hasHeader !== header || JSON.stringify(m.columns) !== JSON.stringify(columns)) return;
      setDateCol(String(m.date));
      setDescCol(String(m.description));
      setRefCol(m.reference !== null ? String(m.reference) : 'none');
      setBalCol(m.balance !== null ? String(m.balance) : 'none');
      // A format read from this file for certain beats the one used last time.
      if (!dates || dates.ambiguous || m.date !== guess.date) {
        setDateFormat(saved.dateFormat);
        setNote(null);
      }
      setAmountKind(m.amount.kind);
      if (m.amount.kind === 'split') {
        setDebitCol(String(m.amount.debit));
        setCreditCol(String(m.amount.credit));
      } else {
        setSignedCol(String(m.amount.column));
        if (m.amount.kind === 'signed') setInvertSigned(m.amount.invert);
        else setTypeCol(String(m.amount.typeColumn));
      }
    },
    [services.imports],
  );

  const applyInspection = useCallback(
    async (nextFile: PickedText, header: boolean, targetAccount: string | null) => {
      const res = services.imports.inspect(nextFile.text, header);
      if (!res.ok) {
        setPickError(res.error.message);
        setInspection(null);
        return;
      }
      const { guess, dates } = res.value;
      setPickError(null);
      setInspection(res.value);
      // Every answer is set, so nothing is left over from the file chosen before.
      setDateCol(String(guess.date));
      setDescCol(String(guess.description));
      setAmountKind(guess.kind);
      setSignedCol(String(guess.amount));
      setInvertSigned(false);
      setDebitCol(String(guess.debit));
      setCreditCol(String(guess.credit));
      setTypeCol(String(guess.type));
      setRefCol(guess.reference === null ? 'none' : String(guess.reference));
      setBalCol(guess.balance === null ? 'none' : String(guess.balance));
      setDateFormat(dates?.format ?? 'DD/MM/YYYY');
      setNote(dates?.ambiguous ? `Dates could be day-first or month-first; ${dates.format} was chosen. Check the dates in the preview.` : null);
      if (targetAccount) await applySaved(targetAccount, header, res.value);
    },
    [applySaved, services.imports],
  );

  /** Forgets the file chosen before, so its rows cannot be imported under the new one's name. */
  const clearPick = () => {
    setFile(null);
    setInspection(null);
    setPdf(null);
    setPdfLocked(null);
    setPdfPassword('');
    setNote(null);
  };

  const handlePickFile = async () => {
    setPickError(null);
    try {
      const picked = await pickFile('csv');
      if (!picked) return;
      clearPick();
      setFile(picked);
      await applyInspection(picked, hasHeader, resolvedAccountId);
    } catch (e) {
      setPickError(e instanceof Error ? e.message : 'Could not read that CSV file.');
    }
  };

  /** PDF → text on the phone → the same five-column table the CSV importer maps, previews and commits. */
  const readPdf = async (p: { name: string; uri: string }, password: string | null) => {
    setPickError(null);
    setReading(true);
    try {
      const r = await paisaAndroid.extractPdfText(p.uri, password);
      if (r.status === 'password_required' || r.status === 'wrong_password') return setPdfLocked(r.status);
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
      // The converted table always has the same headings, so a mapping saved for a CSV never fits it.
      await applyInspection(asFile, true, null);
      setDateFormat(table.dateFormat);
      const notes = [
        table.dateFormatAmbiguous ? `Dates could be day-first or month-first; ${table.dateFormat} was chosen. Check the dates in the preview.` : null,
        table.unresolved ? `${table.unresolved} row${table.unresolved === 1 ? '' : 's'} had no Dr/Cr marker or balance to tell money in from out; ${table.unresolved === 1 ? 'it shows' : 'they show'} as errors in the preview so nothing is guessed.` : null,
      ].filter(Boolean);
      setNote(notes.length ? notes.join(' ') : null);
    } catch {
      setPickError('Could not read this PDF. Try again, or use the CSV export from net banking.');
    } finally {
      setReading(false);
    }
  };

  const handlePickPdf = async () => {
    setPickError(null);
    try {
      const picked = await pickPdf();
      if (!picked) return;
      clearPick();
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
      columns: inspection?.columns,
    };
  }, [amountKind, balCol, creditCol, dateCol, debitCol, descCol, hasHeader, inspection, invertSigned, refCol, signedCol, typeCol]);

  const previewAction = useCallback(async (): Promise<Result<ImportPreview, AppError>> => {
    if (!resolvedAccountId) return err({ code: 'validation', message: 'Choose an account.', fieldErrors: { accountId: 'Choose an account.' } });
    if (!file) return err({ code: 'validation', message: 'Choose a statement file first.', fieldErrors: { file: 'Choose a statement file first.' } });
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
      setLimit(PAGE);
      if (p.period?.end) setClosingDate(p.period.end);
      setStep('preview');
    },
    100,
  );

  const commitAction = useCallback(async (): Promise<Result<ImportOutcome, AppError>> => {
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

  // Back from the preview goes to the columns, not out of the import.
  useEffect(() => {
    if (step !== 'preview') return;
    const sub = BackHandler.addEventListener('hardwareBackPress', () => {
      setStep('map');
      return true;
    });
    return () => sub.remove();
  }, [step]);

  const rows = useMemo(() => [...(previewData?.rows ?? [])].sort((x, y) => ROW_ORDER[x.kind] - ROW_ORDER[y.kind] || x.rowNumber - y.rowNumber), [previewData]);

  if (state.status === 'loading') {
    return (
      <Screen>
        <ScreenHeader title="Import a statement" onBack={navigation.goBack} />
        <SkeletonRows count={5} />
      </Screen>
    );
  }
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
          body="Statements belong to a bank, wallet or card account. Create the account in Paisa before importing its statement."
          action="Add account"
          onAction={() => navigation.navigate('AccountForm')}
        />
      </Screen>
    );
  }

  if (step === 'done' && committed) return <ImportResult navigation={navigation} batch={committed} errors={previewData?.counts.error ?? 0} accountName={previewData?.accountName ?? 'Imported'} />;

  if (step === 'preview' && previewData) {
    const { counts } = previewData;
    const today = services.summaries.today();
    const opened = activeAccounts.find((a) => a.id === resolvedAccountId)?.openingBalanceDate;
    const readable = rows.filter((r) => r.amount !== null);
    const oneWay = readable.length >= 5 && readable.every((r) => r.direction === readable[0]!.direction);
    const unreadable = counts.error === counts.total;
    return (
      <Screen
        key="preview"
        footer={
          <>
            {unreadable ? <Banner tone="warning" text="No row can be imported. Check the date format and columns." /> : null}
            {commitSub.formError ? <Banner tone="danger" text={commitSub.formError} /> : null}
            <Button label="Import statement" icon="check" onPress={commitSub.submit} loading={commitSub.busy} success={commitSub.success} failures={commitSub.failures} disabled={unreadable} />
            <Button label="Back to column mapping" variant="ghost" onPress={() => setStep('map')} />
          </>
        }
      >
        <ScreenHeader title="Import preview" subtitle={`${previewData.accountName} · ${file?.name ?? ''}`} onBack={() => setStep('map')} />
        {previewData.alreadyImportedAt ? (
          <Banner tone="warning" text={`This exact file was already imported on ${formatInstant(previewData.alreadyImportedAt)}. Already-imported rows are skipped automatically.`} />
        ) : null}
        {oneWay ? <Banner tone="warning" text={`All ${readable.length} rows read as money ${readable[0]!.direction === 'credit' ? 'in' : 'out'}. If that is wrong, go back and check the amount columns.`} /> : null}
        {rows.some((r) => r.localDate && r.localDate > today) ? <Banner tone="warning" text="Some rows are dated in the future. Check the date format." /> : null}
        {opened && rows.some((r) => r.localDate && r.localDate < opened) ? (
          <Banner tone="info" icon="info" text={`Rows before ${formatLocalDate(opened)} appear in reports but not in the balance, because your opening balance already includes them.`} />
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
          <TextField label="Statement closing balance (₹)" value={closingBalance} onChangeText={setClosingBalance} keyboardType="numeric" placeholder="Leave blank to skip" error={closingError} helper={amountEcho(closingBalance) ?? undefined} />
          {closingBalance.trim() ? <DateField label="Statement closing date" value={closingDate} onChange={setClosingDate} maximumDate={services.summaries.today()} /> : null}
        </Card>

        <SectionHeader title="Rows" />
        {rows.slice(0, limit).map((r) => {
          const chosen = actions[String(r.rowNumber)] ?? r.defaultAction ?? 'review';
          return (
            <Card key={r.rowNumber} style={styles.rowCard}>
              <View style={styles.rowTop}>
                <Text style={[type.bodyMedium, { flex: 1 }]} numberOfLines={2}>
                  #{r.rowNumber} · {privacyMode && r.kind === 'error' ? r.description.split(' · ').map(maskMoney).join(' · ') : r.description}
                </Text>
                {r.amount !== null ? <View style={styles.rowAmount}><MoneyText value={r.direction === 'debit' ? (-r.amount as Paise) : r.amount} tone={r.direction === 'debit' ? 'expense' : 'transfer'} sign="always" /></View> : null}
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
        {rows.length > limit ? (
          <>
            <Text style={type.caption}>Showing {limit} of {rows.length} rows. The rest are imported too.</Text>
            <Button label="Show more" variant="secondary" onPress={() => setLimit((n) => n + PAGE)} />
          </>
        ) : null}
      </Screen>
    );
  }

  const colOptions = (inspection?.columns ?? []).map((c, i) => ({ value: String(i), label: `${i + 1}. ${c}` }));
  const optionalColOptions = [{ value: 'none', label: 'Not in this file' }, ...colOptions];

  return (
    <Screen
      key="map"
      footer={
        <>
          {previewSub.formError ? <Banner tone="danger" text={previewSub.formError} /> : null}
          <Button label="Preview rows" arrow="forward" onPress={previewSub.submit} loading={previewSub.busy} failures={previewSub.failures} disabled={!file || !inspection || reading} />
        </>
      }
    >
      <ScreenHeader title="Import a statement" onBack={navigation.goBack} />
      <Text style={[type.body, { color: colors.grey }]}>
        Choose your bank or card statement as a CSV or PDF file. It is read on this phone; you preview every row before anything is saved.
      </Text>
      <SelectField
        label="Account"
        value={resolvedAccountId}
        options={activeAccounts.map((a) => ({ value: a.id, label: a.name, icon: a.kind === 'credit_card' ? 'credit-card' : 'landmark' }))}
        onChange={(id) => {
          setAccountId(id);
          previewSub.reset();
          if (inspection && !pdf) void applySaved(id, hasHeader, inspection);
        }}
        error={previewSub.fieldErrors.accountId}
      />
      <Button label={file ? 'Choose a different CSV file' : 'Choose CSV file'} variant={file ? 'secondary' : 'primary'} icon="file-up" onPress={() => { previewSub.reset(); void handlePickFile(); }} disabled={reading} />
      <Button label="Choose PDF statement" variant="secondary" icon="file-up" onPress={() => { previewSub.reset(); void handlePickPdf(); }} loading={reading && !pdfLocked} disabled={reading} />
      {pdf && pdfLocked ? (
        <Card style={{ gap: space.sm }}>
          <Text style={type.body}>{pdfLocked === 'wrong_password' ? 'That password did not open the PDF.' : 'This statement is password-protected.'} Banks usually use a mix of your name, date of birth or customer ID — check the email the statement came with.</Text>
          <TextField label="PDF password" value={pdfPassword} onChangeText={setPdfPassword} secure autoCapitalize="none" error={pdfLocked === 'wrong_password' ? 'Wrong password' : null} />
          <Button label="Open PDF" onPress={() => void readPdf(pdf, pdfPassword)} loading={reading} disabled={!pdfPassword} />
        </Card>
      ) : null}
      {note ? <Banner tone="warning" text={note} /> : null}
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
            label="This file has column headings"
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
                    {(privacyMode ? row.map(maskMoney) : row).join(' · ')}
                  </Text>
                ))}
              </Card>
            </>
          ) : null}
        </>
      ) : null}
    </Screen>
  );
}

/** What the import did, and the way to everything it left for the user. */
function ImportResult({ navigation, batch, errors, accountName }: { navigation: AppScreen<'ImportStatement'>['navigation']; batch: ImportOutcome; errors: number; accountName: string }) {
  const services = useServices();
  const money = useMoney();
  const { state } = useQuery(
    async () => ({
      counts: await services.catalog.reviewCounts(),
      toSort: await services.review.unsortedFrom(batch),
      closing: (await unwrap(services.reconciliation.history(batch.accountId))).records.find((r) => r.importBatchId === batch.id) ?? null,
    }),
    ['transactions', 'accounts'],
  );
  const closing = state.data?.closing;
  const toSort = state.data?.toSort ?? 0;
  const skipped = batch.parsedCount - batch.duplicateCount - batch.linkedCount - batch.createdCount - batch.reviewCount;
  const differs = !!closing && closing.displayDifference !== 0;
  return (
    <Screen
      key="done"
      footer={
        <>
          <Button
            label="View transactions"
            onPress={() => navigation.popTo('MainTabs', { screen: 'Transactions', params: { filters: { accountIds: [batch.accountId], label: accountName }, nonce: nextNonce() } })}
          />
          <Button label="Done" variant="ghost" onPress={navigation.goBack} />
        </>
      }
    >
      <ScreenHeader title="Statement imported" onBack={navigation.goBack} />
      <Banner tone="success" text={`Imported ${batch.fileName}.`} />
      {state.status === 'error' ? <Banner tone="warning" text="The import is saved, but what is waiting for you could not be loaded. Open Import history to see it." /> : null}
      <Card style={styles.summaryCard}>
        <ListRow icon="plus" title={`${batch.createdCount} new transaction${batch.createdCount === 1 ? '' : 's'} created`} detail={batch.uncategorisedCount ? `${batch.uncategorisedCount} still Uncategorised. Open one to choose its category.` : undefined} />
        {toSort > 0 ? <ListRow icon="list-checks" title={`${toSort} payment${toSort === 1 ? '' : 's'} to sort in Pending`} detail="Card bills, cash, transfers and refunds. They are in the balance, but not in spending or income." onPress={() => navigation.popTo('MainTabs', { screen: 'Pending' })} /> : null}
        <ListRow icon="check" title={`${batch.linkedCount} exact match${batch.linkedCount === 1 ? '' : 'es'} linked`} detail="Matched by reference, amount and account" />
        {batch.reviewCount > 0 ? <ListRow icon="circle-help" title={`${batch.reviewCount} row${batch.reviewCount === 1 ? '' : 's'} waiting for you`} detail="Not in any balance yet" /> : null}
        {skipped > 0 ? <ListRow icon="x" title={`${skipped} row${skipped === 1 ? '' : 's'} skipped`} detail={`Import the file again to bring ${skipped === 1 ? 'it' : 'them'} back.`} /> : null}
        {batch.duplicateCount > 0 ? <ListRow icon="copy" title={`${batch.duplicateCount} already imported`} detail="Skipped automatically so re-imports never double count" /> : null}
        {errors > 0 ? (
          <ListRow icon="triangle-alert" iconColor={colors.warning} title={`${errors} row${errors === 1 ? '' : 's'} could not be read`} detail="Not imported. Add them by hand, or import the file again with other columns." />
        ) : null}
      </Card>
      {state.status === 'ready' && batch.statementClosingBalance !== null ? (
        <Card style={styles.summaryCard}>
          <ListRow
            icon={closing && !differs ? 'circle-check' : 'triangle-alert'}
            iconColor={closing && !differs ? colors.lime : colors.warning}
            title={!closing ? 'Closing balance not compared' : differs ? `Difference of ${money.format(Math.abs(closing.displayDifference) as Paise)}` : 'Closing balance matches'}
            detail={!closing ? "The date is before this account's opening balance." : differs && batch.reviewCount > 0 ? 'Rows waiting for you are not counted yet.' : `On ${formatLocalDate(closing.statementDate)}`}
          />
          {differs ? <Button label="Check the difference" variant="secondary" onPress={() => navigation.navigate('Reconcile', { accountId: batch.accountId })} /> : null}
        </Card>
      ) : null}
      {state.status === 'ready' ? <WaitingRows counts={state.data.counts} onOpen={(screen) => navigation.navigate(screen)} /> : null}
    </Screen>
  );
}

const styles = StyleSheet.create({
  summaryCard: { gap: space.xs },
  countsGrid: { gap: space.xs },
  reconBox: { gap: space.md },
  rowCard: { gap: space.sm },
  rowTop: { flexDirection: 'row', alignItems: 'flex-start', gap: space.md },
  // As in ListRow: a large amount must not squeeze the name to nothing.
  rowAmount: { maxWidth: '50%', flexShrink: 0, alignItems: 'flex-end' },
});
