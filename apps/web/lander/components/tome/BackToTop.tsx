"use client";

export function BackToTop() {
  return (
    <a
      href="#top"
      className="sp-footer__top"
      onClick={(e) => {
        e.preventDefault();
        window.scrollTo({ top: 0, behavior: "smooth" });
      }}
    >
      Back to top
    </a>
  );
}
