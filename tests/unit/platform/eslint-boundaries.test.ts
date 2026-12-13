import { ESLint, Linter } from "eslint";
import { describe, expect, it } from "vitest";

const eslint = new ESLint();
const linter = new Linter({ configType: "flat" });

async function lintImportsForFile(filePath: string, code: string) {
  const config = (await eslint.calculateConfigForFile(filePath)) as {
    rules?: Linter.RulesRecord;
  };
  const restrictedRule = config.rules?.["no-restricted-imports"];

  return linter.verify(
    code,
    [
      {
        files: ["**/*.ts"],
        languageOptions: {
          ecmaVersion: "latest",
          sourceType: "module",
        },
        rules: restrictedRule ? { "no-restricted-imports": restrictedRule } : {},
      },
    ],
    filePath,
  );
}

describe("ESLint Modular Monolith architectural boundaries", () => {
  it("forbids src/platform/** from importing src/modules/**", async () => {
    const messages = await lintImportsForFile(
      "src/platform/http/example.ts",
      'import { orderService } from "../../modules/orders/index.js";\nexport { orderService };\n',
    );

    expect(messages).toHaveLength(1);
    expect(messages[0]?.ruleId).toBe("no-restricted-imports");
    expect(messages[0]?.message).toContain("src/platform");
  });

  it("forbids express and deep cross-module imports in *.service.ts while allowing facade and platform imports", async () => {
    const expressViolations = await lintImportsForFile(
      "src/modules/orders/order.service.ts",
      'import express from "express";\nexport { express };\n',
    );
    expect(expressViolations).toHaveLength(1);
    expect(expressViolations[0]?.message).toContain("framework-agnostic");

    const deepImportViolations = await lintImportsForFile(
      "src/modules/orders/order.service.ts",
      'import { WalletModel } from "../wallet-ledger/wallet.model.js";\nexport { WalletModel };\n',
    );
    expect(deepImportViolations).toHaveLength(1);
    expect(deepImportViolations[0]?.message).toContain("public index.ts facade");

    const validImports = await lintImportsForFile(
      "src/modules/orders/order.service.ts",
      [
        'import { creditCashback } from "../wallet-ledger/index.js";',
        'import { logger } from "../../platform/logging/logger.js";',
        'import { orderRepository } from "./order.repository.js";',
        "export { creditCashback, logger, orderRepository };",
      ].join("\n"),
    );
    expect(validImports).toHaveLength(0);
  });

  it("forbids mongoose, models, repositories, and deep cross-module imports in *.controller.ts", async () => {
    const violations = await lintImportsForFile(
      "src/modules/orders/order.controller.ts",
      [
        'import mongoose from "mongoose";',
        'import { OrderModel } from "./order.model.js";',
        'import { orderRepository } from "./order.repository.js";',
        'import { walletService } from "../wallet-ledger/wallet.service.js";',
        "export { mongoose, OrderModel, orderRepository, walletService };",
      ].join("\n"),
    );

    expect(violations).toHaveLength(4);
    expect(violations.every((m) => m.ruleId === "no-restricted-imports")).toBe(true);

    const validImports = await lintImportsForFile(
      "src/modules/orders/order.controller.ts",
      [
        'import { sendEnvelope } from "../../platform/http/envelope.js";',
        'import { orderService } from "./order.service.js";',
        "export { sendEnvelope, orderService };",
      ].join("\n"),
    );
    expect(validImports).toHaveLength(0);
  });
});
