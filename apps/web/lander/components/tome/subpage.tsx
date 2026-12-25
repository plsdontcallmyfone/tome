// Shared shell for the lander's inner pages (Extension, Rewards, Security, Terms): the same header and
// footer as the home page, a plain title block, then sections. No intro animation runs here, so the
// header is shown at once (subpage.css).
import { Inter } from "next/font/google";
import { Header } from "./Header";
import { Footer, FooterCta } from "./sections";
import "./base.css";
import "./tome.css";
import "./subpage.css";

const inter = Inter({ variable: "--font-tome", subsets: ["latin"] });

export function SubPage({ title, lede, note, children }: { title: string; lede: string; note?: React.ReactNode; children: React.ReactNode }) {
  return (
    <div className={`sp-root tm-sub ${inter.variable}`}>
      <Header />
      <main className="tm-sub__main">
        <div className="tm-sub__head">
          <h1 className="sp-h2">{title}</h1>
          <p className="tm-sub__lede">{lede}</p>
          {note ? <div className="tm-sub__note">{note}</div> : null}
        </div>
        {children}
      </main>
      <FooterCta />
      <Footer />
    </div>
  );
}

/** A titled block of prose. */
export function Block({ id, title, children }: { id?: string; title: string; children: React.ReactNode }) {
  return (
    <section id={id} className="tm-block">
      <h2 className="tm-block__title">{title}</h2>
      <div className="tm-block__body">{children}</div>
    </section>
  );
}

/** A grid of short facts: a title and one or two sentences each. */
export function Facts({ items }: { items: { title: string; body: React.ReactNode }[] }) {
  return (
    <ul className="tm-facts">
      {items.map((it) => (
        <li key={it.title} className="tm-fact">
          <h3>{it.title}</h3>
          <p>{it.body}</p>
        </li>
      ))}
    </ul>
  );
}

/** Numbered steps. */
export function Steps({ items }: { items: { title: string; body: React.ReactNode }[] }) {
  return (
    <ol className="tm-steps">
      {items.map((it, i) => (
        <li key={it.title} className="tm-step">
          <span className="tm-step__n" aria-hidden>{i + 1}</span>
          <div>
            <h3>{it.title}</h3>
            <p>{it.body}</p>
          </div>
        </li>
      ))}
    </ol>
  );
}
