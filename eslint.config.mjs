import eslint from "@eslint/js";
import eslintConfigPrettier from "eslint-config-prettier";
import tseslint from "typescript-eslint";

const deepCrossModulePatterns = [
  {
    regex:
      "^\\.\\./(?!\\.\\./platform/)(?!\\.\\./modules/[^/]+/index\\.(?:js|ts)$)(?:[^/]+/(?!index\\.(?:js|ts)$).+|\\.\\./modules/[^/]+/.+)$",
    message:
      "Deep cross-module imports are forbidden. Import exclusively from the target module's public index.ts facade.",
  },
];

export default tseslint.config(
  {
    ignores: ["dist/**", "node_modules/**", "coverage/**"],
  },
  eslint.configs.recommended,
  ...tseslint.configs.recommendedTypeChecked,
  {
    languageOptions: {
      parserOptions: {
        projectService: {
          allowDefaultProject: ["eslint.config.mjs"],
        },
        tsconfigRootDir: import.meta.dirname,
      },
    },
    rules: {
      "@typescript-eslint/no-unused-vars": [
        "error",
        { argsIgnorePattern: "^_", varsIgnorePattern: "^_" },
      ],
      "@typescript-eslint/consistent-type-imports": [
        "error",
        { prefer: "type-imports", fixStyle: "inline-type-imports" },
      ],
      "@typescript-eslint/no-floating-promises": "error",
      "@typescript-eslint/no-misused-promises": [
        "error",
        { checksVoidReturn: { attributes: false } },
      ],
    },
  },
  // Architectural Boundary Rule 1: src/platform/** must never import from src/modules/**
  {
    files: ["src/platform/**/*.ts"],
    rules: {
      "no-restricted-imports": [
        "error",
        {
          patterns: [
            {
              group: ["**/modules/**", "../modules/**", "../../modules/**"],
              message:
                "Shared platform kernel (src/platform) must never import from domain modules (src/modules).",
            },
          ],
        },
      ],
    },
  },
  // Architectural Boundary Rule 2: Prevent deep cross-module imports (use public index.ts facade only)
  {
    files: ["src/modules/**/*.ts"],
    rules: {
      "no-restricted-imports": [
        "error",
        {
          patterns: [...deepCrossModulePatterns],
        },
      ],
    },
  },
  // Architectural Boundary Rule 3: Services must remain framework-agnostic (no express imports)
  {
    files: ["src/modules/**/*.service.ts"],
    rules: {
      "no-restricted-imports": [
        "error",
        {
          paths: [
            {
              name: "express",
              message: "Domain services must be framework-agnostic and must not import express.",
            },
          ],
          patterns: [...deepCrossModulePatterns],
        },
      ],
    },
  },
  // Architectural Boundary Rule 4: Controllers must not import mongoose, models, or repositories
  {
    files: ["src/modules/**/*.controller.ts"],
    rules: {
      "no-restricted-imports": [
        "error",
        {
          paths: [
            {
              name: "mongoose",
              message: "Controllers must not import mongoose directly; call the module service.",
            },
          ],
          patterns: [
            ...deepCrossModulePatterns,
            {
              group: [
                "./*.model.js",
                "./*.model",
                "**/*.model.js",
                "**/*.model",
                "./*.repository.js",
                "./*.repository",
                "**/*.repository.js",
                "**/*.repository",
              ],
              message:
                "Controllers must not import models or repositories directly; call the module service.",
            },
          ],
        },
      ],
    },
  },
  {
    files: ["eslint.config.mjs"],
    ...tseslint.configs.disableTypeChecked,
  },
  eslintConfigPrettier,
);
