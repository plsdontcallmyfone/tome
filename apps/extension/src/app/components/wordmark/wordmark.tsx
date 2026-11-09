import { styled } from 'cadre-styles/jsx';

import { APP_NAME } from '@shared/cadre/constants';

// CADRE wordmark in Marche Super Pro, as on the main Cadre build (owner request
// 2026-10-21, replacing the pixel wordmark). 'Cadre Marche' is the real Marche face
// from public/assets/base.css (the same file as the plain 'Marche' family).
const wordmarkFont = "'Cadre Marche', sans-serif";

/** The Cadre logo (black line art on transparent), served from public/assets. */
export const LOGO_URL = '/assets/avatars/dark-logo.png';

/** The logo as a mask filled with the current text colour, so it shows on light and dark. */
export function LogoMark({ size }: { size: number | string }) {
  return (
    <styled.span
      display="inline-block"
      flexShrink={0}
      bg="currentColor"
      aria-hidden
      style={{
        width: size,
        height: size,
        maskImage: `url(${LOGO_URL})`,
        maskRepeat: 'no-repeat',
        maskPosition: 'center',
        maskSize: 'contain',
      }}
    />
  );
}

const wordmarkSize = {
  sm: { width: 86, height: 18, fontSize: 20 },
  lg: { width: 129, height: 27, fontSize: 30 },
};

export function Wordmark(props: { onClick?(): void; size?: 'sm' | 'lg'; 'data-testid'?: string }) {
  const { width, height, fontSize } = wordmarkSize[props.size ?? 'sm'];
  return (
    <styled.span
      onClick={props.onClick}
      data-testid={props['data-testid']}
      cursor={props.onClick ? 'pointer' : 'default'}
      display="inline-flex"
      alignItems="center"
      gap="space.01"
    >
      <LogoMark size={Math.round(height * 1.7)} />
      <svg
        width={width}
        height={height}
        viewBox={`0 0 ${width} ${height}`}
        fill="none"
        role="img"
        aria-label={APP_NAME}
      >
        <text
          x="0"
          y={height - 2}
          fill="currentColor"
          fontFamily={wordmarkFont}
          fontWeight={800}
          fontSize={fontSize}
          textLength={width}
          lengthAdjust="spacingAndGlyphs"
        >
          CADRE
        </text>
      </svg>
    </styled.span>
  );
}

// Small text in the wordmark face, e.g. the site link
export function PixelText({ text, pixelSize = 2 }: { text: string; pixelSize?: number }) {
  return (
    <styled.span
      aria-label={text}
      style={{ fontFamily: wordmarkFont, fontWeight: 800, fontSize: `${pixelSize * 8}px` }}
    >
      {text}
    </styled.span>
  );
}
