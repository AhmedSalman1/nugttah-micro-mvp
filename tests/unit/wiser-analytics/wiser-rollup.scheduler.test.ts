import { describe, expect, it, vi } from "vitest";
import { WiserRollupScheduler } from "../../../src/modules/wiser-analytics/wiser-rollup.scheduler.js";
import { createLogger } from "../../../src/platform/logging/logger.js";

describe("WiserRollupScheduler lifecycle & resilience", () => {
  const silentLogger = createLogger({ level: "silent", pretty: false });

  it("runs periodic rollup passes when started and stops cleanly with in-flight drain", async () => {
    let releaseFirstPass = (): void => {
      // replaced when first pass starts
    };
    const firstPassGate = new Promise<void>((resolve) => {
      releaseFirstPass = resolve;
    });
    let calls = 0;

    const runDailyRollupForAllMerchants = vi.fn(async () => {
      calls += 1;
      if (calls === 1) {
        await firstPassGate;
      }
      return {
        dateUtc: "2026-05-14",
        totalMerchants: 2,
        succeededCount: 2,
        failedCount: 0,
      };
    });

    const scheduler = new WiserRollupScheduler({
      intervalMs: 20,
      rollupService: { runDailyRollupForAllMerchants },
      logger: silentLogger,
    });

    scheduler.start();
    // Idempotent second start should not register duplicate timers
    scheduler.start();

    // Wait for the first pass to start
    await new Promise((resolve) => setTimeout(resolve, 45));
    expect(runDailyRollupForAllMerchants).toHaveBeenCalledTimes(1);

    let stopCompleted = false;
    const stopPromise = scheduler.stop().then(() => {
      stopCompleted = true;
    });

    // stop() must wait for the in-flight pass to drain
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(stopCompleted).toBe(false);

    releaseFirstPass();
    await stopPromise;
    expect(stopCompleted).toBe(true);

    // Idempotent second stop
    await scheduler.stop();

    const callsAtStop = runDailyRollupForAllMerchants.mock.calls.length;
    await new Promise((resolve) => setTimeout(resolve, 60));
    expect(runDailyRollupForAllMerchants.mock.calls.length).toBe(callsAtStop);
  });

  it("catches unexpected errors during a rollup pass without crashing the worker", async () => {
    const runDailyRollupForAllMerchants = vi.fn(() =>
      Promise.reject(new Error("Transient MongoDB network error")),
    );

    const scheduler = new WiserRollupScheduler({
      intervalMs: 1000,
      rollupService: { runDailyRollupForAllMerchants },
      logger: silentLogger,
    });

    const result = await scheduler.runRollupPass(new Date("2026-05-15T02:00:00.000Z"));
    expect(result).toEqual({
      dateUtc: "2026-05-14",
      totalMerchants: 0,
      succeededCount: 0,
      failedCount: 0,
    });
  });
});
