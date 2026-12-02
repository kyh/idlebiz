import { setTimeout as sleep } from "node:timers/promises";

interface WaitForOptions {
  interval?: number;
  timeout?: number;
}

/**
 * Runs `check` until it stops throwing and returns what it returned, or rethrows its last error once
 * `timeout` ms have passed. The deadline reads `performance.now()`, which `mock.timers` leaves real,
 * so a suite that fakes `Date` still times out.
 */
export const waitFor = async <T>(
  check: () => T | Promise<T>,
  { interval = 50, timeout = 1000 }: WaitForOptions = {},
) => {
  const deadline = performance.now() + timeout;

  for (;;) {
    try {
      return await check();
    } catch (error) {
      if (performance.now() >= deadline) {
        throw error;
      }
    }

    await sleep(interval);
  }
};
