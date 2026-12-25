// Types of the Roku SDK fake (roku-sdk.mjs), for TypeScript tests that import it
// (packages/platform/tests/webgl/scenegraph-sdk).

/** A node as the TS side holds it: the mirror of what the renderer wrote. */
export interface FakeNode {
  type: string;
  r: number;
  props: Record<string, any>;
  children: FakeNode[];
  parent: FakeNode | null;
}

export const created: Record<string, number>;

export function createElement(type: string): FakeNode;
export function setProp(node: FakeNode, name: string, value: unknown): void;
export function insertNode(parent: FakeNode, node: FakeNode, anchor?: FakeNode): void;
export const tmTransaction: { removeNode(parent: FakeNode, node: FakeNode): void };

/** A committed op, while `device.record()` is on. */
export interface FakeOp {
  k: 'create' | 'set' | 'observe' | 'insert';
  node: FakeNode;
  name?: string;
  value?: unknown;
  field?: string;
  parent?: FakeNode;
}

/** The render thread's state of a node: its fields, children and parent. */
export type DeviceView = Record<string, any> & { children: unknown[]; parent: unknown };

export interface FakeDevice {
  (node: FakeNode): DeviceView | undefined;
  info: unknown;
  lose: ((node: FakeNode, field: string, value: unknown) => boolean) | null;
  manual(at?: number): void;
  realtime(): void;
  advance(ms: number): void;
  now(): number;
  record(on?: boolean): FakeOp[][] | null;
  readonly animations: number;
  quirk: boolean;
  reset(): void;
}

export const device: FakeDevice;

export function getAppMemoryMonitor(): Promise<null>;
export function getDeviceInfo(): unknown;
export const fonts: { missing: Set<string>; delay: number; polls: number };
export function getFontMeasure(): {
  getOneLineWidth(ref: unknown, text: string): number;
  getOneLineHeight(ref: unknown): number;
  getAscent(ref: unknown): number;
  getDescent(ref: unknown): number;
};
export function whenFontReady(ref: unknown, options?: { signal?: AbortSignal }): Promise<void>;
