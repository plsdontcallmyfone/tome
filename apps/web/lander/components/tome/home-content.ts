// Copy and links for the homepage. Every claim matches what tome does today
// (testnets, one capped Solana mainnet path).

/** The tome web app: the chat, served by this same app behind the sign-in gate. */
export const APP_URL = "/chat";

/** The extension's Chrome Web Store page. Empty until the listing is live; the page then says it is coming. */
export const EXTENSION_URL = "";

export const navLinks = [
  { label: "Product", href: "/#product" },
  { label: "Strategies", href: "/#strategies" },
  { label: "Privacy", href: "/privacy-policy" },
];

export const footerColumns = [
  {
    title: "Product",
    links: [
      { label: "Open tome", href: APP_URL },
      { label: "On the web and in Chrome", href: "#product" },
      { label: "Strategies", href: "#strategies" },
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
