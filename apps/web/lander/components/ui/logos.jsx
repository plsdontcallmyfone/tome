import { LogoMark } from "../logo";
import { cn } from "../lib/cn";
import { siteImage } from "../lib/site-image";

const SHAPES = { bare: "", circle: "rounded-full", square: "rounded-[0.2em]" };
const SIZES = { auto: "", sm: "size-4", md: "size-6", lg: "size-7" };
const RING = "border border-border-secondary bg-surface-secondary";

const BRANDS = {
  polymarket: "/images/polymarket-logo.png",
  nyse: "/images/nyse-logo.gif",
};
const TOKEN_IMAGES = {
  CBBTC: "/tokens/cbbtc.webp",
  CASH: "/cash.svg",
  USD: "/cash.svg",
};
const CHAIN_LABELS = {
  robinhood: "Robinhood Chain",
  base: "Base",
  hyperliquid: "Hyperliquid",
};
const EQUITY_API = "/api/backend/api/v1/data/logo/equity/";

/** Vector marks for tokens and chains that are drawn rather than fetched. */
const VECTOR_MARKS = {
  Hyperliquid: (
    <svg
      className="web3icons size-full"
      width="24"
      height="24"
      viewBox="0 0 24 24"
      fill="none"
    >
      <g clipPath="url(#hyper-evm__a-web3)">
        <path fill="#072723" d="M24 0H0v24h24z" />
        <path
          fill="#50D2C1"
          d="M20 11.942a9 9 0 0 1-.8 3.795c-.772 1.72-2.62 3.127-4.309 1.63-1.377-1.22-1.632-3.698-3.695-4.06-2.729-.333-2.795 2.854-4.578 3.214-1.987.407-2.646-2.96-2.617-4.488.03-1.529.433-3.678 2.16-3.678 1.987 0 2.121 3.031 4.644 2.867 2.498-.172 2.542-3.325 4.174-4.675 1.408-1.166 3.065-.311 3.894 1.093.769 1.298 1.107 2.822 1.124 4.302z"
        />
      </g>
      <defs>
        <clipPath id="hyper-evm__a-web3">
          <path fill="#fff" d="M0 0h24v24H0z" />
        </clipPath>
      </defs>
    </svg>
  ),
  "Robinhood Chain": (
    <svg
      className="web3icons size-full"
      width="24"
      height="24"
      viewBox="0 0 24 24"
      fill="none"
    >
      <g clipPath="url(#robinhood__a-web3)">
        <path fill="#CF0" d="M24 0H0v24h24z" />
        <path
          fill="#1C180D"
          d="M5.597 20h.37c.067 0 .134-.032.157-.086C8.918 13.13 11.958 9.77 13.866 7.76c.078-.086.045-.15-.068-.15h-3.41a.4.4 0 0 0-.315.15l-2.446 2.889c-.359.428-.448.824-.448 1.39v2.954c-.797 2.13-1.302 3.574-1.672 4.88-.023.083.011.128.09.128M17.905 4.43c-.527-.534-2.906-.555-4.006-.149a2.2 2.2 0 0 0-.55.31 28 28 0 0 0-2.322 2.12c-.079.074-.045.149.067.149h3.782c.347 0 .55.193.55.524v4.066c0 .107.09.14.156.043l2.278-2.835c.37-.46.483-.6.584-1.242.134-.941.056-2.386-.54-2.985m-4.88 10.787 1.559-2.45a.4.4 0 0 0 .045-.193V8.486c0-.107-.079-.15-.157-.064-2.345 2.493-4.174 5.115-5.868 8.272-.043.079.01.15.112.117l3.5-1.027c.395-.116.618-.268.808-.567"
        />
      </g>
      <defs>
        <clipPath id="robinhood__a-web3">
          <path fill="#fff" d="M0 0h24v24H0z" />
        </clipPath>
      </defs>
    </svg>
  ),
  Base: (
    <svg
      className="web3icons size-full"
      width="24"
      height="24"
      viewBox="0 0 24 24"
      fill="none"
    >
      <g clipPath="url(#base__a-web3)">
        <path fill="#00F" d="M24 0H0v24h24z" />
        <path
          fill="#fff"
          d="M4 5.517c0-.52 0-.78.098-.98a.96.96 0 0 1 .44-.44C4.738 4 4.998 4 5.517 4h12.966c.52 0 .78 0 .98.098a.97.97 0 0 1 .439.44c.098.2.098.46.098.979v12.966c0 .52 0 .78-.098.98a.96.96 0 0 1-.44.439c-.2.098-.46.098-.979.098H5.517c-.52 0-.78 0-.98-.098a.96.96 0 0 1-.439-.44C4 19.263 4 19.002 4 18.484z"
        />
      </g>
      <defs>
        <clipPath id="base__a-web3">
          <path fill="#fff" d="M0 0h24v24H0z" />
        </clipPath>
      </defs>
    </svg>
  ),
  BTC: (
    <svg
      className="web3icons size-full"
      width="24"
      height="24"
      viewBox="5.201999664306641 3 13.595952987670898 17.999996185302734"
      fill="none"
    >
      <path
        fill="#F7931A"
        d="M18.763 10.236c.28-1.895-1.155-2.905-3.131-3.591l.64-2.553-1.56-.389-.623 2.49-1.245-.297.631-2.508L11.915 3l-.641 2.562-.992-.234v-.01l-2.157-.54-.415 1.668s1.155.272 1.137.28c.631.163.74.578.722.903l-.722 2.923.162.054-.171-.036-1.02 4.087c-.072.19-.27.478-.712.36.018.028-1.128-.27-1.128-.27l-.776 1.778 2.03.505 1.11.289-.65 2.59 1.56.387.633-2.562 1.253.324-.64 2.554 1.56.388.641-2.59c2.662.505 4.665.308 5.505-2.102.676-1.94-.037-3.05-1.435-3.79 1.02-.225 1.786-.902 1.985-2.282zm-3.564 4.999c-.479 1.94-3.745.884-4.8.63l.857-3.436c1.055.27 4.448.784 3.943 2.796zm.478-5.026c-.433 1.76-3.158.866-4.033.65l.775-3.113c.885.217 3.718.632 3.258 2.463"
      />
    </svg>
  ),
  ETH: (
    <svg
      className="web3icons size-full"
      width="24"
      height="24"
      viewBox="6.375 3 11.25 18"
      fill="none"
    >
      <path fill="#8FFCF3" d="M12 3v6.65l5.625 2.516z" />
      <path fill="#CABCF8" d="m12 3-5.625 9.166L12 9.651z" />
      <path fill="#CBA7F5" d="M12 16.477v4.522l5.625-7.784z" />
      <path fill="#74A0F3" d="M12 21v-4.523l-5.625-3.262z" />
      <path fill="#CBA7F5" d="m12 15.43 5.625-3.263L12 9.65z" />
      <path fill="#74A0F3" d="M6.375 12.167 12 15.429V9.651z" />
      <path
        fill="#202699"
        d="m12 15.429-5.625-3.263L12 3l5.625 9.166zM6.749 11.9l5.16-8.41v6.115zm-.077.23 5.238-2.327v5.364zm5.418-2.327v5.364l5.233-3.038zm0-.198 5.16 2.295-5.16-8.41z"
        fillRule="evenodd"
        clipRule="evenodd"
      />
      <path
        fill="#202699"
        d="M12 16.406 6.375 13.21 12 21l5.625-7.79zm-4.995-2.633 4.905 2.79v4.005zm5.085 2.79v4.005l4.905-6.795z"
        fillRule="evenodd"
        clipRule="evenodd"
      />
    </svg>
  ),
};

/** Sized frame around a logo image (or any child that should fill it). */
export function LogoFrame({
  label,
  decorative = false,
  shape = "circle",
  size = "md",
  ring = false,
  className,
  children,
}) {
  return (
    <span
      {...(label && !decorative
        ? { role: "img", "aria-label": label }
        : { "aria-hidden": true })}
      data-logo-shape={shape}
      className={cn(
        "inline-block shrink-0 overflow-hidden [&>*]:size-full",
        SHAPES[shape],
        SIZES[size],
        ring && RING,
        className,
      )}
    >
      {children}
    </span>
  );
}

function LogoImage({ src }) {
  const resolved = src ? (siteImage(src) ?? null) : null;
  return resolved ? (
    <img
      alt=""
      src={resolved}
      loading="eager"
      className="size-full object-contain"
    />
  ) : null;
}

/** Logo loaded from a URL, resolved to this site's local copy. */
export function RemoteLogo({ src, name, label, ...frame }) {
  return (
    <LogoFrame label={label ?? name} {...frame}>
      <LogoImage src={src} />
    </LogoFrame>
  );
}

const ROBINHOOD_FEATHER =
  "M2.84 24h.53c.096 0 .192-.048.224-.128C7.591 13.696 11.94 8.656 14.67 5.638c.112-.128.064-.225-.096-.225h-4.88a.55.55 0 0 0-.45.225L5.746 9.972c-.514.642-.642 1.236-.642 2.086v4.43c-1.14 3.194-1.862 5.361-2.392 7.32-.032.125.016.192.129.192M20.447.646c-.754-.802-4.157-.834-5.73-.224a3 3 0 0 0-.786.465 41 41 0 0 0-3.323 3.178c-.112.113-.064.225.097.225h5.409c.497 0 .786.289.786.786v6.1c0 .16.128.208.225.064l3.258-4.254c.53-.69.69-.898.835-1.861.192-1.413.08-3.58-.77-4.479m-6.982 16.18 2.231-3.676a.7.7 0 0 0 .064-.29V6.73c0-.16-.112-.225-.224-.097-3.355 3.74-5.971 7.672-8.395 12.407-.06.12.016.225.16.177l5.009-1.54c.565-.174.882-.402 1.155-.852";

/** Product/venue brand: `tome` draws the block mark, others are images. */
export function BrandLogo({ provider, ...frame }) {
  if (provider === "robinhood")
    return (
      <LogoFrame label="robinhood" {...frame}>
        <svg aria-hidden viewBox="0 0 24 24" fill="#CCFF00">
          <path d={ROBINHOOD_FEATHER} />
        </svg>
      </LogoFrame>
    );
  if (provider === "tome")
    return (
      <LogoFrame label="tome" {...frame}>
        <LogoMark tight className="size-full" />
      </LogoFrame>
    );
  return <RemoteLogo src={BRANDS[provider]} label={provider} {...frame} />;
}

/** Stock or ETF logo by ticker (or an explicit `logoUrl`). */
export function EquityLogo({ ticker, alt, logoUrl, ...frame }) {
  return (
    <RemoteLogo
      src={logoUrl ?? `${EQUITY_API}${ticker}`}
      label={alt ?? ticker}
      {...frame}
    />
  );
}

/** Trading venue / protocol logo. */
export function ProtocolLogo({ protocol, ...frame }) {
  return (
    <RemoteLogo
      src={`/api/backend/api/v1/data/logo/protocol/${protocol}`}
      label={protocol}
      {...frame}
    />
  );
}

/**
 * Token logo. Uses `logoUrl` when given (prediction markets and equities),
 * otherwise a vector mark or bundled image for the symbol.
 */
export function TokenLogo({
  symbol,
  logoUrl,
  // Accepted for parity with callers; they do not affect rendering here.
  assetId: _assetId,
  accountRole: _accountRole,
  positionType: _positionType,
  ...frame
}) {
  const mark = VECTOR_MARKS[symbol];
  const src = logoUrl ?? TOKEN_IMAGES[symbol?.toUpperCase()];
  return (
    <LogoFrame label={symbol || undefined} {...frame}>
      {mark && !logoUrl ? mark : <LogoImage src={src} />}
    </LogoFrame>
  );
}

/** Blockchain network logo. */
export function ChainLogo({ chain, shape = "square", ...frame }) {
  const label = CHAIN_LABELS[chain?.toLowerCase()] ?? chain;
  return (
    <LogoFrame label={label} shape={shape} {...frame}>
      {VECTOR_MARKS[label] ?? null}
    </LogoFrame>
  );
}

/** Logo for an arbitrary market entity: explicit `src`, else by kind and id. */
export function EntityLogo({ kind, id, src, alt, ring = true, ...rest }) {
  const frame = { ring, ...rest };
  if (src) return <RemoteLogo src={src} label={alt ?? id} {...frame} />;
  if (kind === "equity") return <EquityLogo ticker={id} alt={alt} {...frame} />;
  return <TokenLogo symbol={id} {...frame} />;
}

/** Publisher logo for a web page URL. */
export function SiteLogo({ url, alt, ...frame }) {
  return <RemoteLogo src={url} label={alt} {...frame} />;
}

/** Whether a venue id names a blockchain we have a mark for. */
export function resolveChainLogo(venue) {
  return { known: venue?.toLowerCase() in CHAIN_LABELS };
}

/** Whether a provider id has a brand logo. */
export function hasBrandMark(provider) {
  return provider === "tome" || provider === "robinhood" || provider in BRANDS;
}
