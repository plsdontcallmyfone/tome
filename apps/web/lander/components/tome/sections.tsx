import { APP_URL, footerColumns } from "./home-content";
import { BackToTop } from "./BackToTop";
import { RevealHeading } from "./RevealHeading";
import { TomeButton } from "./TomeButton";
import { TomeLogo } from "./TomeFace";

export function FooterCta() {
  return (
    <section className="sp-cta tm-cta">
      <div className="sp-cta__content">
        <RevealHeading as="h1" className="sp-h1 sp-cta__title">
          Say the trade.
        </RevealHeading>
        <p>tome reads the market, writes the plan and asks before every order.</p>
        <TomeButton href={APP_URL} variant="light">
          Open tome
        </TomeButton>
        <p className="sp-small sp-cta__trial">Trade live from your own wallet, or try it first with practice USDC at real prices.</p>
      </div>
    </section>
  );
}

export function Footer() {
  return (
    <footer className="sp-footer">
      <div className="sp-footer__top-row">
        <div className="sp-footer__brand">
          <h3 className="sp-h3">Chat to trade, with your key on your device.</h3>
        </div>

        <div className="sp-footer__right">
          <div className="sp-footer__cols">
            {footerColumns.map((col) => (
              <div key={col.title} className="sp-footer__col">
                <span className="sp-footer__label">{col.title}</span>
                <ul>
                  {col.links.map((l) => (
                    <li key={l.label}>
                      <a href={l.href} className="sp-underline">
                        {l.label}
                      </a>
                    </li>
                  ))}
                </ul>
              </div>
            ))}
          </div>
          {/* Mobile: the same columns collapse into accordions. */}
          <div className="sp-footer__accs">
            {footerColumns.map((col) => (
              <details key={col.title}>
                <summary>
                  {col.title}
                  <span className="sp-plus" aria-hidden="true" />
                </summary>
                <ul>
                  {col.links.map((l) => (
                    <li key={l.label}>
                      <a href={l.href}>{l.label}</a>
                    </li>
                  ))}
                </ul>
              </details>
            ))}
          </div>
        </div>
      </div>

      <div className="sp-footer__bottom">
        <TomeLogo className="sp-footer__logo" />
        <div className="sp-footer__legal sp-small">
          <p>© 2026 tome</p>
          <a href="/privacy-policy" className="sp-underline">
            Privacy policy
          </a>
          <BackToTop />
        </div>
      </div>
    </footer>
  );
}
