import type { Metadata } from "next";
import { Header } from "@lander/components/tome/Header";
import { Hero } from "@lander/components/tome/Hero";
import { VenueMarquee } from "@lander/components/tome/VenueMarquee";
import { FivePrompts } from "@lander/components/tome/five-prompts";
import { MirrorFrame } from "@lander/components/tome/mirror-frame";
import { WeftFrame } from "@lander/components/tome/weft-frame";
import { Faq } from "@lander/components/tome/faq";
import { WorkflowExample } from "@lander/components/tome/workflow-example";
import {
  Footer,
  FooterCta,
} from "@lander/components/tome/sections";
import "@lander/components/tome/base.css";
import "@lander/components/tome/tome.css";


const DESCRIPTION =
  "A chat for markets that reads the page you are on, turns ideas into strategies and asks before every trade.";

export const metadata: Metadata = {
  // SITE_URL is the address the lander is served from (set it when deploying), so link previews resolve.
  metadataBase: new URL(process.env.SITE_URL ?? "http://127.0.0.1:12200"),
  title: "tome: say the trade",
  description: DESCRIPTION,
  openGraph: { title: "tome: say the trade", description: DESCRIPTION, images: [{ url: "/og.png", width: 1200, height: 630 }], type: "website" },
  twitter: { card: "summary_large_image", title: "tome: say the trade", description: DESCRIPTION, images: ["/og.png"] },
};

export default function LandingPage() {
  return (
    <div className="sp-root">
      <noscript>
        <style>{`[data-intro],.sp-intro__svg{opacity:1!important}`}</style>
      </noscript>
      <Header intro />
      <main id="page">
        <Hero />
        <VenueMarquee />
      </main>
      <div id="product">
        <MirrorFrame />
<div className="bg-surface-background font-sans font-normal leading-5 tracking-normal text-text-primary">
          <FivePrompts />
        </div>
      </div>
      <WeftFrame part="graph" />
      <div id="strategies">
        <WorkflowExample />
      </div>
      <Faq />
      <FooterCta />
      <Footer />
    </div>
  );
}
