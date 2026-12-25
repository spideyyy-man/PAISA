import { useCallback, useState } from 'react';
import { Text } from 'react-native';
import type { AppError } from '../../domain/errors';
import { err, ok, type Result } from '../../shared/result';
import { exportTransactionsCsv } from '../../application/use-cases/exportCsv';
import { Banner, Button, Card, colors, EmptyState, ErrorState, ListRow, Screen, ScreenHeader, SectionHeader, SkeletonRows, TextField, type } from '../../design-system';
import type { AppScreen } from '../../app/navigation/routes';
import { exportBackup, saveFile } from '../../app/sessionController';
import { useServices } from '../../app/state/session';
import { useQuery } from '../../app/useQuery';
import { useSubmit } from '../../app/useSubmit';
import { formatInstant } from '../shared/formatInstant';

/** S90 / P-33. Exports an encrypted .paisabackup file through Android SAF and shows backup history. */
export function BackupScreen({ navigation }: AppScreen<'Backup'>) {
  const services = useServices();
  const { state, refetch, reload } = useQuery(() => services.catalog.backups(), ['settings']);
  const [password, setPassword] = useState('');
  /** The last attempt: a file name, or null when the folder picker was closed. */
  const [saved, setSaved] = useState<{ fileName: string | null } | null>(null);

  const action = useCallback(async (): Promise<Result<{ fileName: string } | null, AppError>> => {
    setSaved(null);
    if (!password) return err({ code: 'validation', message: 'Enter your current password.', fieldErrors: { password: 'Enter your current password.' } });
    return exportBackup(password);
  }, [password]);

  const { submit, busy, fieldErrors, formError, failures } = useSubmit(
    action,
    (res) => {
      setSaved({ fileName: res?.fileName ?? null });
      if (res) {
        setPassword('');
        void reload();
      }
    },
    150,
    true,
  );

  const [csvSaved, setCsvSaved] = useState<{ done: boolean; text: string } | null>(null);
  const csvAction = useCallback(async (): Promise<Result<{ done: boolean; text: string }, AppError>> => {
    setCsvSaved(null);
    const { csv, count } = await exportTransactionsCsv(services.transactions);
    const name = `paisa-transactions-${services.summaries.today()}.csv`;
    // The byte order mark makes Excel read ₹ and Indian-language names correctly.
    const bom = String.fromCharCode(0xfeff);
    const saved = await saveFile(name, bom + csv, 'text/csv');
    return ok(saved ? { done: true, text: `Saved ${count} transaction${count === 1 ? '' : 's'} to ${name}.` } : { done: false, text: 'No folder was chosen. Nothing was saved.' });
  }, [services]);
  const csvExport = useSubmit(csvAction, setCsvSaved, 0, true);

  return (
    <Screen
      footer={
        <>
          {/* No tick: closing the folder picker also ends without an error, and only a saved file is a backup. */}
          {saved?.fileName ? <Banner tone="success" text={`Saved ${saved.fileName}. Copy it somewhere safe outside this phone.`} /> : null}
          {saved && !saved.fileName ? <Banner tone="info" icon="info" text="No folder was chosen. Nothing was saved." /> : null}
          {formError ? <Banner tone="danger" text={formError} /> : null}
          <Button label="Save encrypted backup" icon="hard-drive-download" onPress={submit} loading={busy} failures={failures} />
        </>
      }
    >
      <ScreenHeader title="Backup" onBack={navigation.goBack} />
      <Text style={[type.body, { color: colors.grey }]}>
        Paisa writes a single encrypted .paisabackup file wherever you choose (Downloads, a USB drive or your own cloud folder). Copy it off this phone so your records survive a lost or broken device.
      </Text>
      <Banner
        tone="info"
        icon="lock"
        text="A backup opens only with the password or recovery code that was active when the backup was created. Changing your password later does not alter older backup files."
      />

      <TextField label="Current password" secure value={password} onChangeText={setPassword} autoComplete="current-password" error={fieldErrors.password} />

      <SectionHeader title="Spreadsheet export" />
      <Banner tone="warning" icon="triangle-alert" text="A CSV file is not encrypted. Anyone who gets it can read your transactions. It cannot be used to restore Paisa." />
      {csvSaved ? <Banner tone={csvSaved.done ? 'success' : 'info'} icon={csvSaved.done ? 'circle-check' : 'info'} text={csvSaved.text} /> : null}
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
              detail={`${b.kind === 'export' ? 'Exported' : 'Restored'} · ${formatInstant(b.createdAt, true)}`}
            />
          ))}
        </Card>
      ) : null}
    </Screen>
  );
}
