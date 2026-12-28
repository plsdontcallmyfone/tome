// The page is a client component (it uses the shared Logo from @tome/ui-chat), so its title lives here.
import type { Metadata } from "next";

export const metadata: Metadata = { title: "Terms of service | tome", description: "The terms for using tome." };

export default function Layout({ children }: { children: React.ReactNode }) {
  return children;
}
