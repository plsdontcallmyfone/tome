import type { Metadata } from "next";
import "@tome/ui-chat/styles.css";
import "./globals.css";
import "./notify.css";
import "./trades.css";
import { connection } from "next/server";
import { Shell } from "@/components/shell";
import { runtimeConfig } from "@/lib/runtime";

export const metadata: Metadata = {
  title: "tome",
  description: "Say what you think will happen. tome turns it into a strategy that runs from your own wallet.",
};

export default async function RootLayout({ children }: { children: React.ReactNode }) {
  // every page renders per request, so the Content Security Policy nonce (proxy.ts) reaches its scripts
  await connection();
  const { apiBase, privyAppId, extensionUrl } = runtimeConfig();
  return (
    <html lang="en">
      <body>
        <Shell apiBase={apiBase} privyAppId={privyAppId} extensionUrl={extensionUrl}>{children}</Shell>
      </body>
    </html>
  );
}
