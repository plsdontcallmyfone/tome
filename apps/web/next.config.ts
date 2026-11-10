import type { NextConfig } from "next";

// @tome/ui-chat ships TypeScript source (shared with the extension), so Next compiles it.
const config: NextConfig = { transpilePackages: ["@tome/ui-chat", "@tome/vault"] };

export default config;
