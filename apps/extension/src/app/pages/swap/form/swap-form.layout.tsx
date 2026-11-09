import { Box } from 'cadre-styles/jsx';
import { useFormikContext } from 'formik';

import { TOKEN_SYMBOL } from '@shared/cadre/constants';
import type { SwapFormValues } from '@shared/models/form.model';
import { RouteUrls } from '@shared/route-urls';

import type { HasChildren } from '@app/common/has-children';
import { Content, Page } from '@app/components/layout';
import { PageHeader } from '@app/features/container/headers/page.header';

export function SwapFormLayout({ children }: HasChildren) {
  const { values } = useFormikContext<SwapFormValues>();
  return (
    <Box width="100%">
      <PageHeader
        title={
          values.swapAssetBase === 'sol'
            ? `Buy ${TOKEN_SYMBOL}`
            : values.swapAssetQuote === 'sol'
              ? `Sell ${TOKEN_SYMBOL}`
              : 'Swap'
        }
        onBackLocation={RouteUrls.Home}
      />
      <Content>
        <Page>{children}</Page>
      </Content>
    </Box>
  );
}
