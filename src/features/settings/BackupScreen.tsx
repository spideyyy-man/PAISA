import { useCallback, useState } from 'react';
import { Text } from 'react-native';
import type { AppError } from '../../domain/errors';
import { err, ok, type Result } from '../../shared/result';
import { exportTransactionsCsv } from '../../application/use-cases/exportCsv';
import { expoFiles } from '../../platform/expoFiles';
import { Banner, Button, Card, colors, EmptyState, ErrorState, ListRow, Screen, ScreenHeader, SectionHeader, SkeletonRows, TextField, type } from '../../design-system';
import type { AppScreen } from '../../app/navigation/routes';
import { exportBackup } from '../../app/sessionController';
import { useServices } from '../../app/state/session';
import { useQuery } from '../../app/useQuery';
import { useSubmit } from '../../app/useSubmit';

/** S90 / P-33. Exports an encrypted .paisabackup file through Android SAF and shows backup history. */
export function BackupScreen({ navigation }: AppScreen<'Backup'>) {
  const services = useServices();
  const { state, refetch } = useQuery(() => services.catalog.backups(), ['settings']);
  const [password, setPassword] = useState('');
  const [savedFile, setSavedFile] = useState<string | null>(null);

  const action = useCallback(async (): Promise<Result<{ fileName: string } | null, AppError>> => {
    if (!password) return err({ code: 'validation', message: 'Enter your current password.', fieldErrors: { password: 'Enter your current password.' } });
    return exportBackup(password);
  }, [password]);

  const { submit, busy, success, fieldErrors, formError } = useSubmit(
    action,
    (res) => {
      setPassword('');
      if (res) {
        setSavedFile(res.fileName);
        refetch();
      }
    },
    150,
  );

  const [csvSaved, setCsvSaved] = useState<string | null>(null);
  const csvAction = useCallback(async (): Promise<Result<string | null, AppError>> => {
    const { csv, count } = await exportTransactionsCsv(services.transactions);
    const name = `paisa-transactions-${services.summaries.today()}.csv`;
    // The byte order mark makes Excel read ₹ and Indian-language names correctly.
    const bom = String.fromCharCode(0xfeff);
    const saved = await expoFiles.saveText(name, bom + csv, 'text/csv');
    return ok(saved ? `Saved ${count} transaction${count === 1 ? '' : 's'} to ${name}.` : null);
  }, [services]);
  const csvExport = useSubmit(csvAction, setCsvSaved, 0);

  return (
    <Screen footer={<Button label="Save encrypted backup" icon="hard-drive-download" onPress={submit} loading={busy} success={success} />}>
      <ScreenHeader title="Backup" onBack={navigation.goBack} />
      <Text style={[type.body, { color: colors.grey }]}>
        Paisa writes a single encrypted .paisabackup file wherever you choose (Downloads, a USB drive or your own cloud folder). Copy it off this phone so your records survive a lost or broken device.
      </Text>
      <Banner
        tone="info"
        icon="lock"
        text="A backup opens only with the password or recovery code that was active when the backup was created. Changing your password later does not alter older backup files."
      />

      {savedFile ? <Banner tone="info" icon="circle-check" text={`Saved ${savedFile}. Copy it somewhere safe outside this phone.`} /> : null}
      <TextField label="Current password" secure value={password} onChangeText={setPassword} autoComplete="current-password" error={fieldErrors.password} />
      {formError ? <Banner tone="danger" text={formError} /> : null}

      <SectionHeader title="Spreadsheet export" />
      <Banner tone="warning" icon="triangle-alert" text="A CSV file is not encrypted. Anyone who gets it can read your transactions. It cannot be used to restore Paisa." />
      {csvSaved ? <Banner tone="info" icon="circle-check" text={csvSaved} /> : null}
      {csvExport.formError ? <Banner tone="danger" text={csvExport.formError} /> : null}
      <Button label="Export CSV" variant="secondary" icon="file-up" onPress={csvExport.submit} loading={csvExport.busy} />

      <SectionHeader title="Backup history" />
      {state.status === 'loading' ? <SkeletonRows count={2} /> : null}
      {state.status === 'error' ? <ErrorState message={state.message} onRetry={refetch} /> : null}
      {state.status === 'ready' && state.data.length === 0 ? (
        <EmptyState icon="hard-drive-download" title="No backups yet" body="Create your first encrypted backup above." />
      ) : null}
      {state.status === 'ready' && state.data.length > 0 ? (
        <Card>
          {state.data.map((b) => (
            <ListRow
              key={b.id}
              icon={b.kind === 'export' ? 'hard-drive-download' : 'hard-drive-upload'}
              title={b.fileName}
              detail={`${b.kind === 'export' ? 'Exported' : 'Restored'} · ${new Date(b.createdAt).toLocaleString('en-IN', { dateStyle: 'medium', timeStyle: 'short' })}`}
            />
          ))}
        </Card>
      ) : null}
    </Screen>
  );
}
