import type { Logger } from "pino";
import { logger as defaultLogger } from "../../platform/logging/logger.js";
import {
  getPreviousUtcDate,
  wiserRollupService as defaultWiserRollupService,
  type RunDailyRollupForAllMerchantsResult,
  type WiserRollupService,
} from "./wiser-rollup.service.js";

export interface WiserRollupSchedulerOptions {
  intervalMs?: number;
  rollupService?: Pick<WiserRollupService, "runDailyRollupForAllMerchants">;
  logger?: Logger;
}

/**
 * Periodic background scheduler rolling up the previous completed UTC day into
 * `daily_analytics` for all active merchants (P005 Rule 3, A004, A008).
 */
export class WiserRollupScheduler {
  private readonly intervalMs: number;
  private readonly service: Pick<WiserRollupService, "runDailyRollupForAllMerchants">;
  private readonly log: Logger;

  private timer: NodeJS.Timeout | null = null;
  private running = false;
  private activePass: Promise<RunDailyRollupForAllMerchantsResult> | null = null;

  constructor(options: WiserRollupSchedulerOptions = {}) {
    this.intervalMs = options.intervalMs ?? 3_600_000;
    this.service = options.rollupService ?? defaultWiserRollupService;
    this.log = options.logger ?? defaultLogger;
  }

  start(): void {
    if (this.running) {
      return;
    }
    this.running = true;
    this.log.info({ intervalMs: this.intervalMs }, "Wiser daily rollup scheduler started");
    this.scheduleNextPass();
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
    if (this.activePass) {
      await this.activePass;
    }
    this.log.info("Wiser daily rollup scheduler stopped");
  }

  async runRollupPass(now: Date = new Date()): Promise<RunDailyRollupForAllMerchantsResult> {
    try {
      const result = await this.service.runDailyRollupForAllMerchants(now);
      if (result.totalMerchants > 0) {
        this.log.info(result, "Completed Wiser daily UTC rollup pass");
      }
      return result;
    } catch (err: unknown) {
      this.log.error({ err }, "Unexpected error while running Wiser daily UTC rollup pass");
      return {
        dateUtc: getPreviousUtcDate(now),
        totalMerchants: 0,
        succeededCount: 0,
        failedCount: 0,
      };
    }
  }

  private scheduleNextPass(): void {
    if (!this.running) {
      return;
    }
    this.timer = setTimeout(() => {
      const run = this.runRollupPass().finally(() => {
        this.activePass = null;
        this.scheduleNextPass();
      });
      this.activePass = run;
    }, this.intervalMs);
  }
}
