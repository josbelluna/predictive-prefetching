import { defineConfig } from "tsup";

export default defineConfig([
  {
    entry: ["src/index.tsx", "src/link.tsx"],
    format: ["esm"],
    platform: "browser",
    target: "es2022",
    external: ["next", "react", "react-dom", "pp-sdk"],
    dts: { compilerOptions: { ignoreDeprecations: "6.0" } },
    sourcemap: true,
    clean: true,
  },
  {
    entry: ["src/manifest.ts", "src/cli.ts"],
    format: ["esm"],
    platform: "node",
    target: "node22",
    external: ["pp-sdk"],
    dts: { compilerOptions: { ignoreDeprecations: "6.0" } },
    sourcemap: true,
    clean: false,
  },
]);
