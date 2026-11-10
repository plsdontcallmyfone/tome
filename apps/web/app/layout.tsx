import type { Metadata } from "next";
import { GeistSans } from "geist/font/sans";
import "@tome/ui-chat/styles.css";
import "./globals.css";
import "./notify.css";
import "./trades.css";
import { Shell } from "@/components/shell";

export const metadata: Metadata = {
  title: "tome",
  description: "Say what you think will happen. tome turns it into a strategy that runs from your own wallet.",
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en" className={GeistSans.variable}>
      <body>
        <Shell>{children}</Shell>
      </body>
    </html>
  );
}
