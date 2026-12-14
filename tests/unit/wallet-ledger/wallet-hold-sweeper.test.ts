import { describe, expect, it, vi } from "vitest";
import { WalletHoldSweeper } from "../../../src/modules/wallet-ledger/wallet-hold-sweeper.js";
import { createLogger } from "../../../src/platform/logging/logger.js";

describe("WalletHoldSweeper lifecycle & resilience", () => {
  const silentLogger = createLogger({ level: "silent", pretty: false });

  it("runs periodic sweeps when started and stops cleanly", async () => {
    const sweepExpiredHolds = vi.fn(() =>
      Promise.resolve({
        scannedCount: 2,
        releasedCount: 2,
        skippedCount: 0,
      }),
    );

    const sweeper = new WalletHoldSweeper({
      intervalMs: 25,
      batchSize: 50,
      walletService: { sweepExpiredHolds },
      logger: silentLogger,
    });

    sweeper.start();
    // Idempotent second start should not register duplicate timers
    sweeper.start();

    await new Promise((resolve) => setTimeout(resolve, 90));
    await sweeper.stop();
    // Idempotent second stop
    await sweeper.stop();

    const callsAtStop = sweepExpiredHolds.mock.calls.length;
    expect(callsAtStop).toBeGreaterThanOrEqual(1);
    expect(sweepExpiredHolds).toHaveBeenCalledWith(expect.any(Date), 50);

    await new Promise((resolve) => setTimeout(resolve, 60));
    expect(sweepExpiredHolds.mock.calls.length).toBe(callsAtStop);
  });

  it("catches unexpected errors during sweep without crashing the worker", async () => {
    const sweepExpiredHolds = vi.fn(() => Promise.reject(new Error("Transient Mongo error")));

    const sweeper = new WalletHoldSweeper({
      intervalMs: 1000,
      batchSize: 10,
      walletService: { sweepExpiredHolds },
      logger: silentLogger,
    });

    const result = await sweeper.sweepExpiredHolds(new Date());
    expect(result).toEqual({
      scannedCount: 0,
      releasedCount: 0,
      skippedCount: 0,
    });
  });
});
