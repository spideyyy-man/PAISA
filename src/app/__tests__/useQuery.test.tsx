import { act, renderHook, waitFor } from '@testing-library/react-native';
import { createEventBus } from '../../shared/events';
import type { VaultServices } from '../composition';
import { useSession } from '../state/session';
import { useQuery } from '../useQuery';

describe('useQuery', () => {
  it('reloads when a restored backup replaces the open vault', async () => {
    const vault = (balance: number) => ({ events: createEventBus(), balance }) as unknown as VaultServices;
    const open = (services: VaultServices | null) => useSession.getState().set({ services });
    open(vault(100));
    const load = jest.fn(async () => (useSession.getState().services as unknown as { balance: number }).balance);
    const { result, unmount } = await renderHook(() => useQuery(load, ['accounts']));
    await waitFor(() => expect(result.current.state).toEqual({ status: 'ready', data: 100 }));
    expect(load).toHaveBeenCalledTimes(1);
    await act(async () => open(vault(250)));
    await waitFor(() => expect(result.current.state).toEqual({ status: 'ready', data: 250 }));
    expect(load).toHaveBeenCalledTimes(2);
    await unmount();
    open(null);
  });
});
