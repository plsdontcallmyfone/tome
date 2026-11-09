import NoActivity from '@assets/images/no-activity.png';
import { Stack } from 'cadre-styles/jsx';

import { Caption } from '@cadre/ui';

export function NoAccountActivity() {
  return (
    <Stack gap="space.06" justifyContent="center" alignItems="center">
      <img src={NoActivity} width="120px" />
      <Caption maxWidth="23ch" textAlign="center">
        No activity yet
      </Caption>
    </Stack>
  );
}
