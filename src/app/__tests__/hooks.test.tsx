import { act, renderHook, waitFor } from '@testing-library/react-native';
import { validationError } from '../../domain/errors';
import { err, ok } from '../../shared/result';
import { useQuery } from '../useQuery';
import { useSubmit } from '../useSubmit';

describe('useSubmit', () => {
  it('repeats the first field error as the form message and counts failures', async () => {
    const { result } = await renderHook(() => useSubmit(async () => err(validationError({ amount: 'Enter an amount.' }))));
    await act(async () => result.current.submit());
    expect(result.current.formError).toBe('Enter an amount.');
    expect(result.current.fieldErrors).toEqual({ amount: 'Enter an amount.' });
    expect(result.current.failures).toBe(1);
    expect(result.current.busy).toBe(false);
  });

  it('can save again on a form that stays open, and keeps the tick on one that closes', async () => {
    const action = jest.fn(async () => ok(1));
    const done = jest.fn();
    const open = await renderHook(() => useSubmit(action, done, 0, true));
    await act(async () => open.result.current.submit());
    await waitFor(() => expect(done).toHaveBeenCalledTimes(1));
    expect(open.result.current.success).toBe(false);
    await act(async () => open.result.current.submit());
    await waitFor(() => expect(done).toHaveBeenCalledTimes(2));

    const closed = jest.fn();
    const closing = await renderHook(() => useSubmit(action, closed, 0));
    await act(async () => closing.result.current.submit());
    await waitFor(() => expect(closed).toHaveBeenCalled());
    expect(closing.result.current.success).toBe(true);
    await act(async () => closing.result.current.reset());
    expect(closing.result.current.success).toBe(false);
  });
});

describe('useQuery', () => {
  it('shows loading while "Try again" runs, then the data', async () => {
    let finish: (v: string) => void = () => undefined;
    const load = jest.fn<Promise<string>, []>().mockRejectedValueOnce(new Error('No luck')).mockImplementation(() => new Promise((r) => { finish = r; }));
    const { result } = await renderHook(() => useQuery(load, []));
    await waitFor(() => expect(result.current.state.status).toBe('error'));
    await act(async () => void result.current.refetch());
    expect(result.current.state.status).toBe('loading');
    await act(async () => finish('data'));
    expect(result.current.state).toEqual({ status: 'ready', data: 'data' });
  });
});
