import { Application } from '@nativescript/core';
import { androidPermission as permissionPort } from '../nativescript/providers/android/permission.ts';

/**
 * The SDK's `PermissionPort` for one runtime permission the app declares in
 * its manifest, by its full name (`android.permission.CAMERA`). It is the
 * Android provider's port (providers/android/permission.ts): `granted`,
 * `prompt` while the system would still show its prompt (also after a
 * refusal it would explain), `denied` once it would not, and `unavailable`
 * when the manifest does not declare it. Querying never prompts.
 */
export function androidPermission(name) {
  return permissionPort(Application.android, [name]);
}
