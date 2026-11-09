export function truncateString(str: string, maxLength: number) {
  if (str.length <= maxLength) {
    return str;
  }
  return str.slice(0, maxLength) + '...';
}

function isFullPage() {
  return document.location.pathname.startsWith('/index.html');
}

const pageMode = isFullPage() ? 'full' : 'popup';

type PageMode = 'popup' | 'full';

type WhenPageModeMap<T> = Record<PageMode, T>;

// don't use whenPageMode for styling - use panda responsive object
export function whenPageMode<T>(pageModeMap: WhenPageModeMap<T>) {
  return pageModeMap[pageMode];
}

export function isPopupMode() {
  return pageMode === 'popup';
}

interface LinearInterpolation {
  start: number;
  end: number;
  t: number;
}

// Linear Interpolation
export function linearInterpolation({ start, end, t }: LinearInterpolation) {
  return (1 - t) * start + t * end;
}
