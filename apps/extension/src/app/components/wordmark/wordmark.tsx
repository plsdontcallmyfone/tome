import { styled } from 'kit-styles/jsx';

import { APP_NAME } from '@shared/tome/constants';

const sizes = { sm: 20, lg: 30 };

/** Plain text wordmark in Geist (no logo art). */
export function Wordmark(props: { onClick?(): void; size?: 'sm' | 'lg'; 'data-testid'?: string }) {
  return (
    <styled.span
      onClick={props.onClick}
      data-testid={props['data-testid']}
      cursor={props.onClick ? 'pointer' : 'default'}
      display="inline-flex"
      alignItems="center"
      style={{
        fontFamily: "'Geist', sans-serif",
        fontWeight: 600,
        fontSize: sizes[props.size ?? 'sm'],
        letterSpacing: '-0.02em',
        lineHeight: 1,
      }}
    >
      {APP_NAME}
    </styled.span>
  );
}
