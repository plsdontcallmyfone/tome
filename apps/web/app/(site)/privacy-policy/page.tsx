import type { Metadata } from "next";
import { Inter } from "next/font/google";
import { Header } from "@lander/components/tome/Header";
import "@lander/components/tome/tome.css";

const inter = Inter({ variable: "--font-tome", subsets: ["latin"] });

export const metadata: Metadata = {
  title: "Tome | Privacy Policy",
  description: "How the Tome website and the Tome browser extension handle your data.",
};

const UPDATED = "21 December 2026";

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section className="mt-10">
      <h2 className="text-[20px] leading-tight font-medium tracking-[-0.01em] text-text-primary">{title}</h2>
      <div className="mt-3 flex flex-col gap-3 text-[15px] leading-relaxed text-text-secondary [&_li]:ml-5 [&_li]:list-disc [&_strong]:font-medium [&_strong]:text-text-primary [&_ul]:flex [&_ul]:flex-col [&_ul]:gap-2">
        {children}
      </div>
    </section>
  );
}

export default function PrivacyPolicyPage() {
  return (
    <main data-header-scroll className={`h-dvh overflow-y-auto bg-surface-background ${inter.variable}`}>
      <Header />
      <div className="mx-auto w-full max-w-[720px] px-5 pt-28 pb-12 md:pt-36 md:pb-20">
        <h1 className="text-[34px] leading-tight font-medium tracking-[-0.02em] text-text-primary md:text-[44px]">
          Privacy Policy
        </h1>
        <p className="mt-3 text-[14px] text-text-tertiary">Last updated {UPDATED}</p>

        <Section title="What this covers">
          <p>
            This policy explains what data Tome handles, why, and what choices you have. It covers the Tome website
            and the <strong>tome browser extension</strong> for Chrome, a chat that opens in the browser side panel
            and can read and use the page you are on.
          </p>
        </Section>

        <Section title="What the extension can see, and when">
          <p>The extension sees a page only when you use tome on it. Nothing runs on pages in the background.</p>
          <ul>
            <li>
              <strong>The page you ask about.</strong> When you ask tome about a page, or ask it to do something on a
              page, it reads that page&apos;s address, title and visible text, and it can take a screenshot of the tab.
              With Explore, it also opens and reads the links on that page.
            </li>
            <li>
              <strong>Sites you approve.</strong> Before tome reads or acts on a site, it asks you. You can allow it
              once, allow it always for that site, or say no. Chrome also asks you to grant access to that site. You
              can remove a site at any time in the extension or in Chrome&apos;s extension settings.
            </li>
            <li>
              <strong>Your open tabs.</strong> tome only sees the tab you are on. It sees the title and address of
              your other open tabs only if you allow that when it asks.
            </li>
            <li>
              <strong>Actions on a page.</strong> When you ask it to, tome can click, type, scroll and move between
              pages in a tab. A glow around the page shows while it is working there.
            </li>
          </ul>
        </Section>

        <Section title="What we collect">
          <ul>
            <li>
              <strong>Your messages.</strong> What you type to tome, and tome&apos;s replies, are sent to and stored on
              our servers so the chat works and your chat history is there when you come back.
            </li>
            <li>
              <strong>Page content you share by using tome.</strong> The address, title, text and screenshots of
              pages tome reads for you are sent to our servers so the AI can answer. This can include whatever is
              visible on that page, including personal information.
            </li>
            <li>
              <strong>Account details.</strong> The extension connects to your Tome account. We keep the account
              identifier and sign-in details you use with Tome, and a session token is stored in the extension so you
              stay signed in.
            </li>
            <li>
              <strong>Trading details, if you use trading.</strong> The public address, label and network of any
              trading key you register, the limits you set, and a record of the trades you approve or reject.
            </li>
          </ul>
          <p>We do not collect your browsing history, and we do not track you across sites.</p>
        </Section>

        <Section title="What stays on your device">
          <ul>
            <li>
              <strong>Trading keys.</strong> If you import a trading key, it is stored only in the extension on your
              device, encrypted with a password you choose. The key and the password are never sent to us. Orders are
              signed on your device, and no trade is placed until you approve it.
            </li>
            <li>
              <strong>Your settings.</strong> Which sites you allowed, whether tome may see your open tabs, and
              similar preferences are stored in the extension&apos;s local storage.
            </li>
          </ul>
        </Section>

        <Section title="How we use data">
          <ul>
            <li>To answer your questions and carry out the actions you ask for.</li>
            <li>To keep your chats, alerts and trade records available in your account.</li>
            <li>To keep the service secure, find and fix faults, and prevent abuse.</li>
          </ul>
          <p>
            We do not sell your data. We do not use it for advertising. We do not use or transfer it to decide
            creditworthiness or for lending.
          </p>
        </Section>

        <Section title="Who we share data with">
          <ul>
            <li>
              <strong>Service providers.</strong> Companies that host our servers and run the AI models that generate
              tome&apos;s answers process your messages and the page content you share, only to provide the service to
              you.
            </li>
            <li>
              <strong>Trading venues.</strong> When you approve a trade, the signed order is sent to the venue you
              connected so it can be carried out.
            </li>
            <li>
              <strong>Legal reasons.</strong> We may disclose data when the law requires it, or to protect the safety
              and rights of our users and of Tome.
            </li>
          </ul>
        </Section>

        <Section title="Chrome Web Store Limited Use">
          <p>
            The use of information received from Chrome APIs by the tome extension adheres to the{" "}
            <a
              className="text-text-primary underline underline-offset-4"
              href="https://developer.chrome.com/docs/webstore/program-policies/limited-use"
              target="_blank"
              rel="noopener noreferrer"
            >
              Chrome Web Store User Data Policy
            </a>
            , including the Limited Use requirements. Data from the pages you use tome on is used only to provide the
            features you see in the extension. People at Tome do not read it, except with your permission, for
            security purposes, to comply with the law, or when it has been aggregated and anonymised for internal
            operations.
          </p>
        </Section>

        <Section title="Keeping and deleting data">
          <p>
            We keep your chats and account data while your account is open. You can ask us to delete your account and
            the data linked to it, and we will do so unless the law requires us to keep some of it. Removing the
            extension deletes everything it stored on your device, including any trading keys kept there.
          </p>
        </Section>

        <Section title="Security">
          <p>
            Data travels between the extension and our servers over an encrypted connection. Trading keys are
            encrypted on your device and lock again after a period of inactivity. No system is perfectly secure, so
            please use a strong vault password and keep your own backup of any key you import.
          </p>
        </Section>

        <Section title="Children">
          <p>Tome is not meant for anyone under 18, and we do not knowingly collect data from children.</p>
        </Section>

        <Section title="Changes">
          <p>
            If we change this policy, we will post the new version here and update the date at the top. If a change
            affects how the extension handles your data, we will tell you in the extension before it takes effect.
          </p>
        </Section>

        <Section title="Contact">
          <p>
            For questions about this policy or to ask for your data to be deleted, contact us through the Support
            section of the tome listing on the Chrome Web Store.
          </p>
        </Section>

        <p className="mt-14 border-t border-border-primary pt-6 text-[13px] text-text-tertiary">© 2026 Tome</p>
      </div>
    </main>
  );
}
