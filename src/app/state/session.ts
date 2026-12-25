import { create } from 'zustand';
import type { VaultServices } from '../composition';
import type { AuthService, VaultHandle } from '../../security/authService';

export type SessionStatus = 'booting' | 'signedOut' | 'locked' | 'onboarding' | 'signedIn' | 'fatal';

type SessionState = {
  status: SessionStatus;
  auth: AuthService | null;
  vault: VaultHandle | null;
  services: VaultServices | null;
  /** Shown once after sign-up; cleared when the user confirms it. */
  pendingRecoveryCode: string | null;
  /** The user never confirmed saving their recovery code and it is no longer in memory: ask them to make a new one. */
  recoveryCodeMissing: boolean;
  fatalMessage: string | null;
  /** User preselected on Sign In (from account switching). */
  preferredUserId: string | null;
  /** Someone already uses Paisa on this phone, so signing out leads to Sign In rather than Welcome. */
  hasUsers: boolean;
  set: (p: Partial<Omit<SessionState, 'set'>>) => void;
};

/** Drives which navigator branch renders (NAVIGATION_SPEC §2). */
export const useSession = create<SessionState>((set) => ({
  status: 'booting',
  auth: null,
  vault: null,
  services: null,
  pendingRecoveryCode: null,
  recoveryCodeMissing: false,
  fatalMessage: null,
  preferredUserId: null,
  hasUsers: false,
  set: (p) => set(p),
}));

/** Screens inside the signed-in tree can rely on services existing. */
export function useServices(): VaultServices {
  const s = useSession((st) => st.services);
  if (!s) throw new Error('No unlocked vault');
  return s;
}
