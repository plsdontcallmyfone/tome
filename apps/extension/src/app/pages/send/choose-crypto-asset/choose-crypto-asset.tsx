import { useNavigate } from 'react-router';

import { Box, styled } from 'cadre-styles/jsx';

import { RouteUrls } from '@shared/route-urls';

import { Card, Content, Page } from '@app/components/layout';
import { AssetList } from '@app/features/asset-list/asset-list';
import { PageHeader } from '@app/features/container/headers/page.header';

export function ChooseCryptoAsset() {
  const navigate = useNavigate();

  return (
    <>
      <PageHeader isSettingsVisibleOnSm={false} />
      <Content>
        <Page>
          <Card
            contentStyle={{ p: 'space.00' }}
            header={
              <styled.h1 textStyle="heading.03" p="space.05">
                choose asset <br /> to send
              </styled.h1>
            }
          >
            <Box pb="space.04" px="space.05">
              <AssetList onSelectAsset={id => navigate(`${RouteUrls.SendCryptoAsset}/${id}`)} />
            </Box>
          </Card>
        </Page>
      </Content>
    </>
  );
}
