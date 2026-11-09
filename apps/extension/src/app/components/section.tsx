import type { ReactNode } from 'react';

import { Stack, styled } from 'cadre-styles/jsx';

import { InfoCardRow } from '@app/components/info-card/info-card';

/** A titled group of info-card rows, as the wallet's review and summary cards lay them out. */
export function InfoSection({
  title,
  rows,
  children,
  testId,
}: {
  title: string;
  rows?: [string, ReactNode][];
  children?: ReactNode;
  testId?: string;
}) {
  return (
    <Stack gap="space.03" width="100%" data-testid={testId}>
      <styled.span textStyle="label.01" mt="space.02">
        {title}
      </styled.span>
      {rows?.map(([k, v]) => <InfoCardRow key={k} title={k} value={v} />)}
      {children}
    </Stack>
  );
}
