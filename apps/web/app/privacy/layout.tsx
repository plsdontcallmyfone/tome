// The page is a client component (it uses the shared Logo from @tome/ui-chat), so its title lives here.
import type { Metadata } from "next";

export const metadata: Metadata = { title: "Privacy policy (draft) | Tome", description: "How tome handles your data. Draft, not yet approved." };

export default function Layout({ children }: { children: React.ReactNode }) {
  return children;
}
