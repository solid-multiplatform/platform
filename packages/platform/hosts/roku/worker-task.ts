/**
 * Typed bridge to the SceneGraph `WorkerTask` component.
 *
 * The Task node runs BrightScript on a separate thread. TypeScript cannot
 * execute in that thread, so this API posts a command and observes the
 * response. The commands are in `components/WorkerTask.brs`; an app's own
 * Task component takes its requests through `postComponentTask`.
 */
import {
  createElement,
  insertNode,
  setProp,
  tmTransaction,
} from '@roku-sdk/solid';

export type WorkerRequest =
  /** The user's closed-caption setting (`roDeviceInfo.GetCaptionsMode`). */
  | { op: 'caption-mode' }
  /** What the device decodes, its DRM systems and its display's HDR formats. */
  | { op: 'media-capabilities' }
  /**
   * Whether the internet is reachable and the link in use
   * (`roDeviceInfo.GetInternetStatus`, `GetConnectionType`).
   */
  | { op: 'network-info' };

/** A response acknowledges that the worker has finished its requested effects. */
export class RokuTaskResponseError extends Error {}

interface WorkerResponse<T = any> {
  ok: boolean;
  result?: T;
  error?: string;
}

export interface RokuTaskOptions {
  timeoutMs?: number;
  parent?: any;
}

export interface RokuTaskHandle<T> {
  cancel(): void;
  result: Promise<T>;
}

let hostRoot: object | undefined;
export function setTaskRoot(root: object | undefined) {
  hostRoot = root;
}

export function postRokuTask<T = any>(
  request: WorkerRequest,
  options: RokuTaskOptions = {},
): RokuTaskHandle<T> {
  return postComponentTask<T>('WorkerTask', request, options);
}

/** Send an app-owned request to a SceneGraph Task with request/response fields. */
export function postComponentTask<T>(
  component: string,
  request: { op: string; [key: string]: unknown },
  options: RokuTaskOptions = {},
): RokuTaskHandle<T> {
  const parent = options.parent || hostRoot || null;
  let settled = false;
  let task: any = null;
  let timer: any = null;

  let resolveResult!: (value: T) => void;
  let rejectResult!: (reason?: any) => void;
  const result = new Promise<T>((resolve, reject) => {
    resolveResult = resolve;
    rejectResult = reject;
  });

  const cleanup = () => {
    if (timer !== null) {
      clearTimeout(timer);
      timer = null;
    }
    if (task && parent) {
      try {
        setProp(task, 'control', 'STOP');
        tmTransaction.removeNode(parent, task);
      } catch {
        // The task may already have been removed by a route teardown.
      }
    }
    task = null;
  };

  const finish = (fn: () => void) => {
    if (settled) return;
    settled = true;
    cleanup();
    fn();
  };

  if (!parent) {
    finish(() => rejectResult(new Error('WorkerTask: no SceneGraph root')));
    return { cancel: () => {}, result };
  }

  try {
    task = createElement(component);
    setProp(task, 'request', request);
    setProp(task, 'onResponse', (response: WorkerResponse<T>) => {
      if (!response || (response.ok !== true && response.ok !== false)) {
        finish(() => rejectResult(new Error('WorkerTask failed')));
        return;
      }
      if (response.ok === false)
        finish(() =>
          rejectResult(
            new RokuTaskResponseError(response.error || 'WorkerTask failed'),
          ),
        );
      else finish(() => resolveResult(response.result as T));
    });
    insertNode(parent, task);
    setProp(task, 'control', 'RUN');
  } catch (error) {
    finish(() => rejectResult(error));
    return { cancel: () => {}, result };
  }

  const timeoutMs = Math.max(1, options.timeoutMs ?? 10000);
  if (!settled)
    timer = setTimeout(() => {
      finish(() =>
        rejectResult(new Error(`WorkerTask timed out after ${timeoutMs}ms`)),
      );
    }, timeoutMs);

  return {
    result,
    cancel: () => finish(() => rejectResult(new Error('WorkerTask cancelled'))),
  };
}
