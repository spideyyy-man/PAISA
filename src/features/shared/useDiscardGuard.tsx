import { useNavigation, usePreventRemove, type NavigationAction } from '@react-navigation/native';
import { useState } from 'react';
import { Dialog } from '../../design-system';

/** Asks before Back throws away typed input. Render the returned dialog inside the screen. */
export function useDiscardGuard(dirty: boolean, body = 'What you entered has not been saved.') {
  const navigation = useNavigation();
  const [pending, setPending] = useState<NavigationAction | null>(null);
  usePreventRemove(dirty, ({ data }) => setPending(data.action));
  return (
    <Dialog
      visible={!!pending}
      title="Discard changes?"
      body={body}
      confirmLabel="Discard"
      cancelLabel="Keep editing"
      destructive
      onCancel={() => setPending(null)}
      onConfirm={() => {
        setPending(null);
        if (pending) navigation.dispatch(pending);
      }}
    />
  );
}
