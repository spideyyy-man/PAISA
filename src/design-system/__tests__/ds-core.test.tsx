import { act, fireEvent, renderHook, screen, waitFor } from '@testing-library/react-native';
import { useState } from 'react';
import { AccessibilityInfo, StyleSheet, Text } from 'react-native';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import { renderUi } from '../../../test/renderUi';
import { usePreferences } from '../../app/state/preferences';
import { Button } from '../components/Button';
import { Banner } from '../components/feedback';
import { IconButton, ListRow } from '../components/layout';
import { BottomSheet, Dialog, SelectField } from '../components/overlays';
import { FilterChip, Segmented } from '../components/selection';
import * as motionHooks from '../motion';
import { colors } from '../tokens';

const noop = () => undefined;

function Sheet() {
  const [open, setOpen] = useState(true);
  return (
    <BottomSheet visible={open} onClose={() => setOpen(false)} title={open ? 'Filters' : 'Other'}>
      <Text>{open ? 'Body' : 'Changed'}</Text>
    </BottomSheet>
  );
}

describe('BottomSheet', () => {
  it('names its one close button and unmounts after closing', async () => {
    await renderUi(<Sheet />);
    expect(screen.getAllByRole('button', { name: /Close/ })).toHaveLength(1);
    await fireEvent.press(screen.getByRole('button', { name: 'Close Filters' }));
    expect(screen.queryByText('Changed')).toBeNull();
    await waitFor(() => expect(screen.queryByText('Body')).toBeNull());
  });

  it('cannot be closed while it saves', async () => {
    const onClose = jest.fn();
    const { rerender } = await renderUi(<BottomSheet visible busy onClose={onClose} title="Edit"><Text>Body</Text></BottomSheet>);
    await fireEvent.press(screen.getByRole('button', { name: 'Close Edit' }));
    expect(onClose).not.toHaveBeenCalled();
    await rerender(<SafeAreaProvider><BottomSheet visible onClose={onClose} title="Edit"><Text>Body</Text></BottomSheet></SafeAreaProvider>);
    await fireEvent.press(screen.getByRole('button', { name: 'Close Edit' }));
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('keeps its title and content while it slides away', async () => {
    const sheet = (visible: boolean, title: string) => <SafeAreaProvider><BottomSheet visible={visible} onClose={noop} title={title}><Text>{`${title} body`}</Text></BottomSheet></SafeAreaProvider>;
    const { rerender } = await renderUi(sheet(true, 'A'));
    await act(async () => usePreferences.getState().set({ reduceMotion: false }));
    await rerender(sheet(false, 'B'));
    expect(screen.getByText('A')).toBeTruthy();
    expect(screen.getByText('A body')).toBeTruthy();
    expect(screen.queryByText(/^B/)).toBeNull();
    await waitFor(() => expect(screen.queryByText('A')).toBeNull(), { timeout: 5000 });
  });
});

describe('useMotionOff', () => {
  it('follows "remove animations" when it changes while the app runs', async () => {
    const change = async (off: boolean) => {
      const calls = jest.mocked(AccessibilityInfo.addEventListener).mock.calls as unknown as [string, (off: boolean) => void][];
      await act(async () => calls.filter(([name]) => name === 'reduceMotionChanged').forEach(([, listener]) => listener(off)));
    };
    usePreferences.getState().set({ reduceMotion: false });
    const { result } = await renderHook(() => motionHooks.useMotionOff());
    expect(result.current).toBe(false);
    await change(true);
    expect(result.current).toBe(true);
    await change(false);
    expect(result.current).toBe(false);
  });
});

describe('Button', () => {
  it('shakes for a new failure, not for one from before it was shown', async () => {
    const shake = jest.fn();
    const spy = jest.spyOn(motionHooks, 'useShake').mockReturnValue({ style: { transform: [{ translateX: 0 }] } as unknown as ReturnType<typeof motionHooks.useShake>['style'], shake });
    const button = (failures: number) => <Button label="Save" onPress={noop} failures={failures} />;
    const { rerender } = await renderUi(button(1));
    expect(shake).not.toHaveBeenCalled();
    await rerender(button(2));
    expect(shake).toHaveBeenCalledTimes(1);
    await rerender(button(0));
    expect(shake).toHaveBeenCalledTimes(1);
    await rerender(button(1));
    expect(shake).toHaveBeenCalledTimes(2);
    spy.mockRestore();
  });
});

describe('Dialog', () => {
  it('cannot be cancelled while its action runs', async () => {
    const onCancel = jest.fn();
    const { rerender } = await renderUi(<Dialog visible title="Delete?" confirmLabel="Delete" onConfirm={noop} onCancel={onCancel} loading />);
    await fireEvent.press(screen.getByRole('button', { name: 'Cancel' }));
    expect(onCancel).not.toHaveBeenCalled();
    await rerender(<Dialog visible title="Delete?" confirmLabel="Delete" onConfirm={noop} onCancel={onCancel} />);
    await fireEvent.press(screen.getByRole('button', { name: 'Cancel' }));
    expect(onCancel).toHaveBeenCalledTimes(1);
  });
});

describe('SelectField', () => {
  it('shows why an option is unavailable and does not choose it', async () => {
    const onChange = jest.fn();
    await renderUi(<SelectField label="Account" value={null} onChange={onChange} options={[{ value: 'a', label: 'Cash', disabled: true, disabledReason: 'Pick a bank account' }]} />);
    await fireEvent.press(screen.getByRole('button', { name: /Account/ }));
    expect(screen.getByText('Pick a bank account')).toBeTruthy();
    await fireEvent.press(screen.getByRole('button', { name: /Cash, unavailable/ }));
    expect(onChange).not.toHaveBeenCalled();
  });

  it('speaks its own label, and what it shows for a value that is not in the list', async () => {
    await renderUi(<SelectField label="Account" spokenLabel="Account for Swiggy" value="gone" placeholder="Archived account" onChange={noop} options={[]} />);
    expect(screen.getByRole('button', { name: 'Account for Swiggy: Archived account' })).toBeTruthy();
  });
});

describe('ListRow', () => {
  it('is one switch when it has a toggle', async () => {
    const onChange = jest.fn();
    await renderUi(<ListRow title="Hide amounts" detail="Everywhere" toggle={{ value: false, onChange }} />);
    await fireEvent.press(screen.getByRole('switch', { name: 'Hide amounts' }));
    expect(onChange).toHaveBeenCalledTimes(1);
    expect(onChange).toHaveBeenCalledWith(true);
  });
});

describe('IconButton', () => {
  it('says what its count means and ignores presses when disabled', async () => {
    const onPress = jest.fn();
    await renderUi(<IconButton icon="sliders-horizontal" label="Filters" badge={2} badgeWord="active" onPress={onPress} disabled />);
    await fireEvent.press(screen.getByRole('button', { name: 'Filters, 2 active' }));
    expect(onPress).not.toHaveBeenCalled();
  });
});

describe('selection', () => {
  it('gives chips a 48dp target and marks the chosen segment as checked', async () => {
    const options = [{ value: 'a', label: 'Out' }, { value: 'b', label: 'In' }];
    const { rerender } = await renderUi(
      <>
        <FilterChip label="Food" selected onPress={noop} />
        <Segmented label="Direction" value="a" onChange={noop} options={options} />
      </>,
    );
    expect(StyleSheet.flatten(screen.getByRole('button', { name: 'Food' }).props.style).minHeight).toBe(48);
    expect(screen.getByRole('radio', { name: 'Out', checked: true })).toBeTruthy();
    await rerender(<Segmented label="Direction" value={null} onChange={noop} options={options} />);
    expect(screen.queryByRole('radio', { checked: true })).toBeNull();
  });
});

describe('Banner', () => {
  it('announces failures and shows success in lime', async () => {
    const { rerender } = await renderUi(<Banner tone="danger" text="Not saved" />);
    expect(screen.getByRole('alert').props.accessibilityLiveRegion).toBe('assertive');
    await rerender(<Banner tone="success" text="Saved" />);
    expect(StyleSheet.flatten(screen.getByRole('alert').props.style).borderColor).toBe(colors.lime);
  });

  it('is one button when it can be pressed', async () => {
    const onPress = jest.fn();
    await renderUi(<Banner text="₹5 waiting" spokenText="5 rupees waiting" onPress={onPress} />);
    expect(screen.queryByRole('alert')).toBeNull();
    await fireEvent.press(screen.getByRole('button', { name: '5 rupees waiting' }));
    expect(onPress).toHaveBeenCalledTimes(1);
  });
});
