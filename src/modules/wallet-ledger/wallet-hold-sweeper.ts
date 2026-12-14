import type { Logger } from "pino";
import { logger as defaultLogger } from "../../platform/logging/logger.js";
import {
  walletService as defaultWalletService,
  type SweepExpiredHoldsResult,
  type WalletService,
} from "./wallet.service.js";

export interface WalletHoldSweeperOptions {
  intervalMs?: number;
  batchSize?: number;
  walletService?: Pick<WalletService, "sweepExpiredHolds">;
  logger?: Logger;
}

/**
 * Background sweeper releasing expired 15-minute wallet holds (A006, database.md §4.2).
 * Uses the same transactional release path as POS cancellation so concurrent requests
 * never race or corrupt wallets.heldBalanceMinor.
 */
export class WalletHoldSweeper {
  private readonly intervalMs: number;
  private readonly batchSize: number;
  private readonly service: Pick<WalletService, "sweepExpiredHolds">;
  private readonly log: Logger;

  private timer: NodeJS.Timeout | null = null;
  private running = false;
  private activeSweep: Promise<SweepExpiredHoldsResult> | null = null;

  constructor(options: WalletHoldSweeperOptions = {}) {
    this.intervalMs = options.intervalMs ?? 30_000;
    this.batchSize = options.batchSize ?? 100;
    this.service = options.walletService ?? defaultWalletService;
    this.log = options.logger ?? defaultLogger;
  }

  start(): void {
    if (this.running) {
      return;
    }
    this.running = true;
    this.log.info(
      { intervalMs: this.intervalMs, batchSize: this.batchSize },
      "Wallet hold sweeper started",
    );
    this.scheduleNextSweep();
  }

  async stop(): Promise<void> {
    if (!this.running) {
      return;
    }
    this.running = false;
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = null;
    }
    if (this.activeSweep) {
      await this.activeSweep;
    }
    this.log.info("Wallet hold sweeper stopped");
  }

  async sweepExpiredHolds(now: Date = new Date()): Promise<SweepExpiredHoldsResult> {
    try {
      const result = await this.service.sweepExpiredHolds(now, this.batchSize);
      if (result.releasedCount > 0) {
        this.log.info(result, "Released expired wallet holds");
      }
      return result;
    } catch (err: unknown) {
      this.log.error({ err }, "Unexpected error while sweeping expired wallet holds");
      return {
        scannedCount: 0,
        releasedCount: 0,
        skippedCount: 0,
      };
    }
  }

  private scheduleNextSweep(): void {
    if (!this.running) {
      return;
    }
    this.timer = setTimeout(() => {
      const run = this.sweepExpiredHolds().finally(() => {
        this.activeSweep = null;
        this.scheduleNextSweep();
      });
      this.activeSweep = run;
    }, this.intervalMs);
  }
}
