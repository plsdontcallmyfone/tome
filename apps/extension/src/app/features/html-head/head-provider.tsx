import { HeadProvider as ReactHeadProvider, Title } from 'react-head';

import { APP_NAME } from '@shared/cadre/constants';

export function HeadProvider() {
  return (
    <ReactHeadProvider>
      <WalletMetaTags />
    </ReactHeadProvider>
  );
}

// Plain text name, no favicon: the fork ships no logo.
function WalletMetaTags() {
  return <Title>{APP_NAME}</Title>;
}
