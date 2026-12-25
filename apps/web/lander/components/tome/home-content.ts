// Copy and links for the homepage. Every claim matches what tome does today
// (practice USDC by default; live trades on mainnet, each approved and signed on your device).

/** The tome web app: the chat, served by this same app behind the sign-in gate. */
export const APP_URL = "/chat";

/** The extension's Chrome Web Store page. Empty until the listing is live; the page then says it is coming. */
export const EXTENSION_URL = "";

export const navLinks = [
  { label: "Product", href: "/#product" },
  { label: "Strategies", href: "/#strategies" },
  { label: "Extension", href: "/extension" },
  { label: "Rewards", href: "/rewards" },
  { label: "Security", href: "/security" },
];

export const footerColumns = [
  {
    title: "Product",
    links: [
      { label: "Open tome", href: APP_URL },
      { label: "tome for Chrome", href: "/extension" },
      { label: "Strategies", href: "/#strategies" },
      { label: "Rewards", href: "/rewards" },
      { label: "Security", href: "/security" },
    ],
  },
  {
    title: "Legal",
    links: [
      { label: "Privacy policy", href: "/privacy-policy" },
      { label: "Terms", href: "/terms" },
    ],
  },
];
