/* eslint-disable @next/next/no-img-element */

/**
 * The venues tome trades on, as a strip that scrolls on its own and never stops. Each venue is its own
 * published wordmark in the brand's own colours (public/site/venues/wordmarks/NOTICE.md). Heights differ so the long, flat wordmarks and the compact lockups read at the same size.
 */
const VENUES = [
  { id: "hyperliquid", name: "Hyperliquid", h: 23 },
  { id: "solana", name: "Solana", h: 22 },
  { id: "jupiter", name: "Jupiter", h: 34 },
  { id: "ethereum", name: "Ethereum", h: 36 },
  { id: "uniswap", name: "Uniswap", h: 30 },
  { id: "base", name: "Base", h: 23 },
  { id: "arbitrum", name: "Arbitrum", h: 34 },
  { id: "chrome", name: "Chrome", h: 32 },
] as const;

function Row({ hidden }: { hidden?: boolean }) {
  return (
    <ul className="tm-venues__row" aria-hidden={hidden || undefined}>
      {VENUES.map((v) => (
        <li key={v.id} className="tm-venue" style={{ ["--h" as string]: `${v.h}px` }}>
          <img src={`/site/venues/wordmarks/${v.id}.svg`} alt={hidden ? "" : v.name} />
        </li>
      ))}
    </ul>
  );
}

export function VenueMarquee() {
  return (
    <section className="tm-venues" aria-label="Where tome trades">
      <span className="tm-venues__label">Trades on</span>
      <span className="tm-venues__divider" aria-hidden="true" />
      <div className="tm-venues__track">
        <div className="tm-venues__move">
          <Row />
          <Row hidden />
        </div>
      </div>
    </section>
  );
}
