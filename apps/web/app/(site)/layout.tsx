// Root layout of the public site: the landing page (/) and its privacy policy (/privacy-policy). It is a separate
// root layout from the app's (app/(app)/layout.tsx): no sign-in gate, no app stylesheets, Tailwind from lander/.
import type { Metadata } from "next";
import { connection } from "next/server";
import "@lander/globals.css";

export const metadata: Metadata = {
  title: "tome",
  description:
    "A chat for markets that reads the page you are on, turns ideas into strategies and asks before every trade.",
};

export default async function SiteLayout({ children }: { children: React.ReactNode }) {
  // rendered per request, so the Content Security Policy nonce (proxy.ts) reaches the page's scripts
  await connection();
  return (
    <html
      lang="en"
      className="light h-full bg-surface-background max-md:bg-surface-primary"
      style={{ colorScheme: "light" }}
    >
      <body className="h-dvh overflow-hidden bg-surface-background font-sans text-text-primary max-md:bg-surface-primary">
        {children}
      </body>
    </html>
  );
}
