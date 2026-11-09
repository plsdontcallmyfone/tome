import { useState } from 'react';
import { Outlet } from 'react-router';

import { HomePageSelectors } from '@tests/selectors/home.selectors';
import { HStack, Stack, styled } from 'cadre-styles/jsx';

import { AssetList, type AssetNetworkFilter } from '@app/features/asset-list/asset-list';

const FILTER_KEY = 'cadre:asset-filter';
const FILTERS: { id: AssetNetworkFilter; label: string }[] = [
  { id: 'all', label: 'All' },
  { id: 'cadre', label: 'Cadre' },
  { id: 'solana', label: 'Native' },
];

function readFilter(): AssetNetworkFilter {
  try {
    const v = localStorage.getItem(FILTER_KEY);
    return v === 'cadre' || v === 'solana' ? v : 'all';
  } catch {
    return 'all';
  }
}

export function Assets() {
  const [filter, setFilter] = useState<AssetNetworkFilter>(readFilter);
  const choose = (f: AssetNetworkFilter) => {
    setFilter(f);
    try {
      localStorage.setItem(FILTER_KEY, f);
    } catch {
      // remembered for this session only
    }
  };
  return (
    <Stack data-testid={HomePageSelectors.AssetList}>
      <HStack gap="space.01" mt="-space.04" pb="space.01" data-testid="asset-filter">
        {FILTERS.map(f => (
          <styled.button
            key={f.id}
            type="button"
            onClick={() => choose(f.id)}
            aria-pressed={filter === f.id}
            data-testid={`asset-filter-${f.id}`}
            textStyle="label.03"
            display="inline-flex"
            alignItems="center"
            justifyContent="center"
            height="28px"
            lineHeight="1"
            px="space.03"
            // Diatype's capitals sit 1px high in a centred line box
            pt="2px"
            borderRadius="round"
            border="default"
            cursor="pointer"
            bg={filter === f.id ? 'ink.text-primary' : 'transparent'}
            color={filter === f.id ? 'ink.background-primary' : 'ink.text-primary'}
            borderColor={filter === f.id ? 'ink.text-primary' : 'ink.border-default'}
            _hover={filter === f.id ? {} : { bg: 'ink.component-background-hover' }}
          >
            {f.label}
          </styled.button>
        ))}
      </HStack>
      <AssetList showPending filter={filter} />
      <Outlet />
    </Stack>
  );
}
