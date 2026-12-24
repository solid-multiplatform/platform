// A lease client for core-lease.test.mjs, run as a separate process:
//   node core-lease-child.mjs <home> <device> <agent> <holdMs|stdin> [waitMs]
// Prints one JSON line per event: waiting, granted, released, busy. With
// `stdin` it holds the device until its standard input closes.
import { acquire, release } from '../lib/lease.mjs';

const [home, device, agent, hold, wait] = process.argv.slice(2);
const say = (event, extra = {}) =>
  process.stdout.write(
    JSON.stringify({ event, agent, t: Date.now(), ...extra }) + '\n',
  );
try {
  const lease = await acquire(home, device, {
    agent,
    oneShot: true,
    waitMs: wait === undefined ? Infinity : Number(wait),
    command: 'test',
    onWait: ({ position }) => say('waiting', { position }),
  });
  say('granted', { reclaimed: lease.reclaimed.map((old) => old.reason) });
  if (hold === 'stdin') {
    process.stdin.resume();
    await new Promise((resolve) => process.stdin.on('end', resolve));
  } else await new Promise((resolve) => setTimeout(resolve, Number(hold)));
  await release(home, device, { token: lease.token });
  say('released');
} catch (error) {
  say('busy', { code: error.exitCode, message: error.message });
  process.exitCode = error.exitCode ?? 1;
}
