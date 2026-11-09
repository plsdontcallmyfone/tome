export function buildEnterKeyEvent(onClick: () => void) {
  return (event: React.KeyboardEvent<HTMLInputElement>) => {
    if (event.key === 'Enter' && onClick) {
      onClick();
    }
  };
}
