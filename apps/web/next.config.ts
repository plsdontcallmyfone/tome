import type { NextConfig } from "next";

// @tome/ui-chat ships TypeScript source (shared with the extension), so Next compiles it.
// The landing page (app/(site), lander/) is styled with Tailwind v4, compiled by its Turbopack loader. Files
// without Tailwind directives (the app's own stylesheets) pass through it unchanged.
const config: NextConfig = {
  transpilePackages: ["@tome/ui-chat", "@tome/vault"],
  turbopack: { rules: { "*.css": { loaders: ["@tailwindcss/turbopack"], as: "*.css" } } },
};

export default config;
