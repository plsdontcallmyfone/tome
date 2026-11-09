// Stands in for the UI kit's Favicon (webpack swaps it in, see webpack.config.base.js). The kit's own
// version asks a Google service for each site's icon, which tells Google every site the user connects
// to. This one makes no network request: it shows the first letter of the site's name.
interface Props {
  origin: string;
  size?: number;
}

export function Favicon({ origin, size = 16 }: Props) {
  let host = origin;
  try {
    host = new URL(origin).hostname;
  } catch {
    // not a URL: use the text as given
  }
  const letter = (host.replace(/^www\./, '')[0] ?? '?').toUpperCase();
  return (
    <span
      aria-hidden
      style={{
        display: 'inline-flex',
        alignItems: 'center',
        justifyContent: 'center',
        width: size,
        height: size,
        borderRadius: '50%',
        background: 'rgba(127, 127, 127, 0.18)',
        fontSize: Math.max(9, Math.round(size * 0.55)),
        fontWeight: 600,
        lineHeight: 1,
        flex: 'none',
      }}
    >
      {letter}
    </span>
  );
}
