import { defineConfig, globalIgnores } from "eslint/config";
import nextPlugin from "@next/eslint-plugin-next";

// TEMPORARY (TypeScript 7, PR #38): typescript-eslint does not support TS 7 yet and throws as
// soon as it is loaded, and eslint-config-next loads it even for JavaScript. So until it does:
//   - no eslint-config-next (its react / react-hooks / jsx-a11y / typescript rules are off);
//   - .ts/.tsx files are not linted; type errors are still caught by `tsc --noEmit` and `next build`;
//   - the JavaScript files (scripts, configs) get the Next.js rules only.
// When typescript-eslint supports TS 7, restore the previous config:
//   import nextVitals from "eslint-config-next/core-web-vitals";
//   import nextTs from "eslint-config-next/typescript";
//   defineConfig([...nextVitals, ...nextTs, globalIgnores([".next/**", "out/**", "build/**", "next-env.d.ts"])])
const eslintConfig = defineConfig([
  {
    files: ["**/*.{js,mjs,cjs,jsx}"],
    plugins: { "@next/next": nextPlugin },
    rules: { ...nextPlugin.configs.recommended.rules, ...nextPlugin.configs["core-web-vitals"].rules },
  },
  globalIgnores([
    ".next/**",
    "out/**",
    "build/**",
    "next-env.d.ts",
    // TEMPORARY until typescript-eslint supports TypeScript 7 (see above).
    "**/*.ts",
    "**/*.tsx",
  ]),
]);

export default eslintConfig;
