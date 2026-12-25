// Test page (not linked from the site): five ways to show the landing page's widgets on scroll, each with the
// exact widget components the landing page uses, so the owner can scroll through them and pick one.
import type { Metadata } from "next";
import { Header } from "@lander/components/tome/Header";
import "@lander/components/tome/base.css";
import "@lander/components/tome/tome.css";
import { ScrollLab } from "./lab";

export const metadata: Metadata = {
  title: "tome: scroll styles for the widgets (test)",
  robots: { index: false, follow: false },
};

export default function ScrollLabPage() {
  return (
    <div className="sp-root">
      <Header />
      <ScrollLab />
    </div>
  );
}
