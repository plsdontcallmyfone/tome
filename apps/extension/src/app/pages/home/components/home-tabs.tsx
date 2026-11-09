import { Suspense } from 'react';
import { useLocation, useNavigate } from 'react-router';

import { Box, Stack } from 'cadre-styles/jsx';

import { Tabs } from '@cadre/ui';

import { RouteUrls } from '@shared/route-urls';

import { LoadingSpinner } from '@app/components/loading-spinner';

interface HomeTabsProps {
  children: React.ReactNode;
}

const tabs = [
  { value: RouteUrls.Home, label: 'Assets', testId: 'tab-assets' },
  { value: RouteUrls.Activity, label: 'Activity', testId: 'tab-activity' },
  { value: RouteUrls.Jobs, label: 'Jobs', testId: 'tab-jobs' },
  { value: RouteUrls.Agent, label: 'Agent', testId: 'tab-agent' },
];

export function HomeTabs({ children }: HomeTabsProps) {
  const navigate = useNavigate();
  const location = useLocation();
  const current =
    tabs.find(t => t.value !== RouteUrls.Home && location.pathname.startsWith(t.value))?.value ??
    RouteUrls.Home;

  return (
    <Stack flexGrow={1} mt={{ base: 0, md: 'space.05' }} gap="space.06">
      <Tabs.Root onValueChange={slug => navigate(slug)} value={current}>
        <Tabs.List>
          {tabs.map(t => (
            <Tabs.Trigger key={t.value} data-testid={t.testId} value={t.value}>
              {t.label}
            </Tabs.Trigger>
          ))}
        </Tabs.List>
      </Tabs.Root>
      <Suspense fallback={<LoadingSpinner pb="72px" />}>
        <Box px={{ base: 'space.05', md: 0 }} width="100%">
          {children}
        </Box>
      </Suspense>
    </Stack>
  );
}
