import { Directory, File } from 'expo-file-system';
import * as ScreenCapture from 'expo-screen-capture';
import type { FilePort, ScreenSecurityPort } from '../application/ports/platform';

const cancelled = (e: unknown) => {
  const x = e as { code?: string; message?: string };
  return x?.code === 'ERR_PICKER_CANCELLED' || /cancel/i.test(x?.message ?? '');
};

/** expo-file-system (SDK 58 object API). Both pickers go through SAF, so Paisa needs no storage permission. */
export const expoFiles: FilePort = {
  async pickText(mimeTypes) {
    const res = await File.pickFileAsync({ mimeTypes });
    if (res.canceled) return null;
    const file = res.result;
    return { name: file.name, text: await file.text(), size: file.size ?? 0 };
  },
  async pickUri(mimeTypes) {
    const res = await File.pickFileAsync({ mimeTypes });
    if (res.canceled) return null;
    return { name: res.result.name, uri: res.result.uri, size: res.result.size ?? 0 };
  },
  async saveText(name, text, mimeType) {
    let dir: Directory;
    try {
      dir = await Directory.pickDirectoryAsync();
    } catch (e) {
      if (cancelled(e)) return null;
      throw e;
    }
    const file = dir.createFile(name, mimeType);
    await file.write(text);
    return { uri: file.uri };
  },
};

export const expoScreenSecurity: ScreenSecurityPort = {
  setBlocked: (blocked) => (blocked ? ScreenCapture.preventScreenCaptureAsync('paisa') : ScreenCapture.allowScreenCaptureAsync('paisa')),
};
