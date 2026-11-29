import type { Metadata } from "next";
import "@tome/ui-chat/styles.css";
import "./globals.css";
import "./notify.css";
import "./trades.css";
import { connection } from "next/server";
import { Shell } from "@/components/shell";

export const metadata: Metadata = {
  title: "Tome",
  description: "Say what you think will happen. tome turns it into a strategy that runs from your own wallet.",
};

export default async function RootLayout({ children }: { children: React.ReactNode }) {
  // every page renders per request, so the Content Security Policy nonce (proxy.ts) reaches its scripts
  await connection();
  return (
    <html lang="en">
      <body>
        <Shell>{children}</Shell>
      </body>
    </html>
  );
}
