import { openingBalanceFromInput, type Account } from '../../domain/accounts/account';
import { toLocalDate, type EpochMs } from '../../domain/dates/localDate';
import { invariant, notFound, type AppError } from '../../domain/errors';
import { assertPaise, subtractPaise, type Paise } from '../../domain/money/paise';
import { err, ok, type Result } from '../../shared/result';
import type {
  BankConnectivityProvider,
  ConsentInitiation,
  DiscoveredBankAccount,
} from '../ports/connectivity';
import type { BankConsent, VaultRepositories } from '../ports/repositories';
import type { VaultContext } from './context';
import { ingestionUseCases } from './ingestion';

export type ConnectivityContext = VaultContext & {
  connectivityProvider: BankConnectivityProvider;
};

export function connectivityUseCases(ctx: ConnectivityContext) {
  const { repos, uow, clock, ids, events, connectivityProvider } = ctx;
  const ingestion = ingestionUseCases(ctx);
  const today = () => toLocalDate(clock.now(), clock.tzOffsetMin());

  async function availability() {
    return connectivityProvider.isAvailable();
  }

  async function initiateBankConsent(input: { institutionId: string; institutionName: string }): Promise<Result<{ consent: BankConsent; initiation: ConsentInitiation }, AppError>> {
    const avail = await connectivityProvider.isAvailable();
    if (!avail.available) {
      return err({
        code: 'feature_unavailable',
        feature: 'Bank connectivity',
        phase: 3,
        message: avail.reason ?? 'Bank connection is unavailable.',
      });
    }
    const init = await connectivityProvider.initiateConsent(input);
    if (!init.ok) return init;

    const now = clock.now();
    const consent: BankConsent = {
      id: ids.uuid(),
      provider: connectivityProvider.providerId,
      institutionId: input.institutionId,
      institutionName: input.institutionName,
      consentHandle: init.value.consentHandle,
      consentId: init.value.consentId,
      status: init.value.status,
      lastSyncAt: null,
      lastError: null,
      createdAt: now,
      updatedAt: now,
    };
    await repos.consents.insert(consent);
    return ok({ consent, initiation: init.value });
  }

  async function discoverAccounts(localConsentId: string): Promise<Result<{ consent: BankConsent; accounts: DiscoveredBankAccount[] }, AppError>> {
    const consent = await repos.consents.findById(localConsentId);
    if (!consent || !consent.consentId) return err(notFound('bank consent'));

    const statusRes = await connectivityProvider.checkConsentStatus(consent.consentId);
    if (!statusRes.ok) return statusRes;
    const now = clock.now();
    await repos.consents.updateStatus(consent.id, { status: statusRes.value }, now);

    if (statusRes.value === 'revoked' || statusRes.value === 'expired' || statusRes.value === 'failed') {
      return err(invariant('consent.inactive', `Bank consent is ${statusRes.value}.`));
    }
    if (statusRes.value !== 'active') {
      return err(invariant('consent.pending', 'Consent has not been approved by the bank yet.'));
    }

    const discovered = await connectivityProvider.discoverAccounts(consent.consentId);
    if (!discovered.ok) return discovered;
    return ok({ consent: { ...consent, status: statusRes.value }, accounts: discovered.value });
  }

  async function addConnectedAccounts(localConsentId: string, selected: DiscoveredBankAccount[]): Promise<Result<Account[], AppError>> {
    if (selected.length === 0) return err(invariant('accounts.empty', 'Select at least one account to track.'));
    const consent = await repos.consents.findById(localConsentId);
    if (!consent || !consent.consentId) return err(notFound('bank consent'));
    if (consent.status !== 'active') {
      const check = await connectivityProvider.checkConsentStatus(consent.consentId);
      if (!check.ok || check.value !== 'active') {
        return err(invariant('consent.inactive', 'Consent is not active.'));
      }
      await repos.consents.updateStatus(consent.id, { status: 'active' }, clock.now());
    }

    const now = clock.now();
    const openDate = today();
    const existing = await repos.accounts.list({ includeArchived: true });
    const created: Account[] = [];

    await uow.run(async (r) => {
      for (let i = 0; i < selected.length; i++) {
        const d = selected[i]!;
        // Fetch supported balance if not already included
        let balPaise = d.balancePaise;
        let balType = d.balanceType;
        let balAt = d.balanceAsOf;
        let availCredit = d.availableCreditPaise;

        if (balPaise === null) {
          const bRes = await connectivityProvider.fetchBalance(consent.consentId!, d.externalAccountId);
          if (bRes.ok && bRes.value) {
            balPaise = bRes.value.balancePaise;
            balType = bRes.value.balanceType;
            balAt = bRes.value.asOf;
            availCredit = bRes.value.availableCreditPaise ?? availCredit;
          }
        }

        const openingRaw = balPaise ?? (0 as Paise);
        const opening = openingBalanceFromInput(d.kind, assertPaise(openingRaw));
        const name = (await r.accounts.nameTaken(d.name)) ? `${d.name} (${d.last4 ?? i + 1})` : d.name;

        const account: Account = {
          id: ids.uuid(),
          name,
          institution: d.institutionName,
          kind: d.kind,
          last4: d.last4,
          currency: 'INR',
          openingBalance: opening,
          openingBalanceDate: openDate,
          connectionState: 'connected',
          connectionProvider: consent.provider,
          connectionConsentId: consent.id,
          connectionExternalAccountId: d.externalAccountId,
          connectionLastSyncAt: now,
          connectionError: null,
          bankBalance: balPaise !== null ? openingBalanceFromInput(d.kind, assertPaise(balPaise)) : null,
          bankBalanceType: balType,
          bankBalanceSource: balPaise !== null ? consent.provider : null,
          bankBalanceAt: balAt,
          availableCredit: availCredit,
          displayOrder: existing.length + i,
          archivedAt: null,
          createdAt: now,
          updatedAt: now,
        };
        await r.accounts.insert(account);
        if (d.last4) {
          await r.accounts.addAlias(account.id, 'masked_number', d.last4, ids.uuid(), now);
        }
        await r.audit.record({ id: ids.uuid(), entityType: 'account', entityId: account.id, action: 'create', reason: 'connected_account', after: account, at: now });
        created.push(account);
      }
    });

    events.emit('accounts');
    return ok(created);
  }

  /**
   * Synchronizes a connected account: verifies consent, fetches transactions (idempotently)
   * and supported balance, updates connection state honestly on failures/revocation,
   * and creates a reconciliation record if calculated vs bank balance diverges.
   */
  async function syncAccount(accountId: string, opts?: { from?: EpochMs; to?: EpochMs }): Promise<Result<{ syncedTransactions: number; balanceUpdated: boolean }, AppError>> {
    const account = await repos.accounts.findById(accountId);
    if (!account) return err(notFound('account'));
    if (!account.connectionConsentId || !account.connectionExternalAccountId) {
      return err(invariant('account.not_connected', 'This account is not linked to a bank connection.'));
    }

    const consent = await repos.consents.findById(account.connectionConsentId);
    if (!consent || !consent.consentId) return err(notFound('bank consent'));

    const now = clock.now();
    const statusRes = await connectivityProvider.checkConsentStatus(consent.consentId);
    if (!statusRes.ok) {
      await repos.accounts.updateConnection(
        account.id,
        {
          connectionState: 'requires_attention',
          connectionProvider: account.connectionProvider,
          connectionConsentId: account.connectionConsentId,
          connectionExternalAccountId: account.connectionExternalAccountId,
          connectionLastSyncAt: account.connectionLastSyncAt,
          connectionError: statusRes.error.message,
        },
        now,
      );
      events.emit('accounts');
      return statusRes;
    }

    if (statusRes.value === 'revoked' || statusRes.value === 'expired') {
      await repos.consents.updateStatus(consent.id, { status: statusRes.value, lastError: `Consent ${statusRes.value}` }, now);
      await repos.accounts.updateConnection(
        account.id,
        {
          connectionState: 'disconnected',
          connectionProvider: account.connectionProvider,
          connectionConsentId: account.connectionConsentId,
          connectionExternalAccountId: account.connectionExternalAccountId,
          connectionLastSyncAt: account.connectionLastSyncAt,
          connectionError: `Bank consent was ${statusRes.value}. Reconnect to resume syncing.`,
        },
        now,
      );
      events.emit('accounts');
      return err(invariant('consent.revoked', `Bank consent was ${statusRes.value}.`));
    }

    const from = opts?.from ?? account.connectionLastSyncAt ?? now - 30 * 86_400_000;
    const to = opts?.to ?? now;

    const txRes = await connectivityProvider.fetchTransactions({
      consentId: consent.consentId,
      externalAccountId: account.connectionExternalAccountId,
      from,
      to,
    });
    if (!txRes.ok) {
      await repos.accounts.updateConnection(
        account.id,
        {
          connectionState: 'requires_attention',
          connectionProvider: account.connectionProvider,
          connectionConsentId: account.connectionConsentId,
          connectionExternalAccountId: account.connectionExternalAccountId,
          connectionLastSyncAt: account.connectionLastSyncAt,
          connectionError: txRes.error.message,
        },
        now,
      );
      events.emit('accounts');
      return txRes;
    }

    let syncedTransactions = 0;
    for (const item of txRes.value) {
      const ing = await ingestion.ingestObservation({
        source: 'account_aggregator',
        externalEventId: item.externalEventId,
        rawText: item.rawNarration,
        occurredAt: item.occurredAt,
        accountId: account.id,
        structured: {
          amountPaise: item.amountPaise,
          direction: item.direction,
          status: item.status,
          reference: item.reference,
          merchant: item.merchant,
          balancePaise: item.balanceAfterPaise,
          balanceType: item.balanceType,
        },
      });
      if (ing.ok && ing.value.kind !== 'duplicate_ignored') syncedTransactions++;
    }

    let balanceUpdated = false;
    const balRes = await connectivityProvider.fetchBalance(consent.consentId, account.connectionExternalAccountId);
    if (balRes.ok && balRes.value) {
      const b = balRes.value;
      const assetPositiveBankBal = openingBalanceFromInput(account.kind, assertPaise(b.balancePaise));
      await repos.accounts.updateBankBalance(
        account.id,
        {
          bankBalance: assetPositiveBankBal,
          bankBalanceType: b.balanceType,
          bankBalanceSource: consent.provider,
          bankBalanceAt: b.asOf,
          availableCredit: b.availableCreditPaise ?? null,
        },
        now,
      );
      balanceUpdated = true;

      // Reconcile calculated vs bank-reported balance without inventing income/expense
      const calcBal = (await repos.accounts.balances()).find((x) => x.accountId === account.id)?.calculated ?? account.openingBalance;
      const diff = subtractPaise(assetPositiveBankBal, calcBal);
      if (diff !== 0) {
        await uow.run(async (r: VaultRepositories) => {
          const recId = ids.uuid();
          await r.reconciliations.insert({
            id: recId,
            accountId: account.id,
            statementDate: toLocalDate(b.asOf, clock.tzOffsetMin()),
            statementBalance: assetPositiveBankBal,
            calculatedBalance: calcBal,
            difference: diff,
            balanceType: b.balanceType,
            source: 'account_aggregator',
            status: 'difference_open',
            adjustmentTransactionId: null,
            importBatchId: null,
            note: `Observed ${b.balanceType} balance differs from calculated ledger balance.`,
            createdAt: now,
            resolvedAt: null,
          });
        });
      }
    }

    await repos.consents.updateStatus(consent.id, { status: 'active', lastSyncAt: now, lastError: null }, now);
    await repos.accounts.updateConnection(
      account.id,
      {
        connectionState: 'connected',
        connectionProvider: account.connectionProvider,
        connectionConsentId: account.connectionConsentId,
        connectionExternalAccountId: account.connectionExternalAccountId,
        connectionLastSyncAt: now,
        connectionError: null,
      },
      now,
    );

    events.emit('accounts', 'transactions');
    return ok({ syncedTransactions, balanceUpdated });
  }

  async function disconnectAccount(accountId: string): Promise<Result<void, AppError>> {
    const account = await repos.accounts.findById(accountId);
    if (!account) return err(notFound('account'));
    const now = clock.now();
    if (account.connectionConsentId) {
      const consent = await repos.consents.findById(account.connectionConsentId);
      if (consent?.consentId) {
        await connectivityProvider.revokeConsent(consent.consentId);
        await repos.consents.updateStatus(consent.id, { status: 'revoked', lastError: null }, now);
      }
    }
    await repos.accounts.updateConnection(
      account.id,
      {
        connectionState: 'disconnected',
        connectionProvider: account.connectionProvider,
        connectionConsentId: account.connectionConsentId,
        connectionExternalAccountId: account.connectionExternalAccountId,
        connectionLastSyncAt: account.connectionLastSyncAt,
        connectionError: null,
      },
      now,
    );
    await repos.audit.record({ id: ids.uuid(), entityType: 'account', entityId: account.id, action: 'update', reason: 'disconnect', at: now });
    events.emit('accounts');
    return ok(undefined);
  }

  return { availability, initiateBankConsent, discoverAccounts, addConnectedAccounts, syncAccount, disconnectAccount };
}
