/**
 * Scene roots a test file rendered and has not disposed. Every unit file in
 * a worker shares one renderer, so a root left mounted stays in the scene and
 * answers the next file's hit tests and node searches. `tests/reset.ts`
 * disposes what is left when a file ends.
 */
const live = new Set<() => void>();

export function trackRoot(dispose: () => void): () => void {
  const tracked = () => {
    if (live.delete(tracked)) dispose();
  };
  live.add(tracked);
  return tracked;
}

export function disposeLiveRoots(): void {
  for (const dispose of [...live]) dispose();
}
