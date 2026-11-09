import { useState } from 'react';

import { HStack, Stack, styled } from 'cadre-styles/jsx';
import { useField } from 'formik';

import { InfoCircleIcon, Input, Link } from '@cadre/ui';

import { BasicTooltip } from '@app/ui/components/tooltip/basic-tooltip';

interface FeeRowProps {
  /** formatted fee, e.g. "0.000001 CADRE" */
  value: string;
  tooltip: string;
  /** agent chain: the fee is editable (base units, at least the minimum) */
  editable?: boolean;
  minFeeUnits?: string;
}

/** The wallet's fees row: "Fee" with an info tooltip, the value on the right. */
export function FeeRow({ value, tooltip, editable, minFeeUnits }: FeeRowProps) {
  const [field] = useField('fee');
  const [editing, setEditing] = useState(false);
  return (
    <Stack gap="space.03" width="100%">
      <HStack alignItems="center" justifyContent="space-between" width="100%">
        <BasicTooltip label={tooltip} side="bottom">
          <HStack gap="space.01">
            <styled.span color="ink.text-subdued" textStyle="label.02">
              Fee
            </styled.span>
            <InfoCircleIcon color="ink.text-subdued" variant="small" />
          </HStack>
        </BasicTooltip>
        <HStack gap="space.03">
          <styled.span textStyle="label.02" data-testid="fee-value">
            {value}
          </styled.span>
          {editable && (
            <Link textStyle="label.03" onClick={() => setEditing(!editing)}>
              {editing ? 'Done' : 'Edit'}
            </Link>
          )}
        </HStack>
      </HStack>
      {editable && editing && (
        <Input.Root>
          <Input.Label>Fee in base units (minimum {minFeeUnits})</Input.Label>
          <Input.Field {...field} inputMode="numeric" data-testid="fee-input" />
        </Input.Root>
      )}
    </Stack>
  );
}
