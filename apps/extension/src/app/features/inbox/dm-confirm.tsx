import { useState } from 'react';

import { HStack, Stack, styled } from 'cadre-styles/jsx';

import { Button, Callout, Sheet, SheetHeader } from '@cadre/ui';

import type { Summary } from '@shared/cadre/summary';

import { InfoCardRow } from '@app/components/info-card/info-card';
import { useToast } from '@app/features/toasts/use-toast';
import { call } from '@app/query/cadre/api';
import { useRefreshCadre } from '@app/query/cadre/hooks';

interface Pending {
  id: string;
  summary: Summary;
}

/**
 * Every DM action from the inbox is prepared in the background (dms.ts: built locally, fee from
 * the chain's social rule), shown here in the same words a site approval uses (summary.ts), and
 * only signed when the user confirms.
 */
export function useDmAction(onDone?: () => void) {
  const toast = useToast();
  const refresh = useRefreshCadre();
  const [pending, setPending] = useState<Pending | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function prepare(action: string, params: Record<string, unknown>) {
    setError(null);
    setBusy(true);
    try {
      setPending(await call<Pending>('dmPrepare', { action, params }));
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function confirm() {
    if (!pending) return;
    setBusy(true);
    setError(null);
    try {
      await call('dmSend', { id: pending.id });
      toast.success('Sent: it lands in the next block');
      setPending(null);
      await refresh();
      onDone?.();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  const sheet = pending ? (
    <Sheet header={<SheetHeader title="Review" />} isShowing onClose={() => setPending(null)}>
      <Stack px="space.05" pb="space.05" gap="space.03" data-testid="dm-confirm">
        <styled.span textStyle="heading.05" data-testid="dm-confirm-headline">
          {pending.summary.headline}
        </styled.span>
        {pending.summary.warnings.map(w => (
          <Callout key={w} variant="warning" data-testid="dm-confirm-warning">
            {w}
          </Callout>
        ))}
        {pending.summary.sections.map(sec => (
          <Stack key={sec.title} gap="space.02">
            <styled.span textStyle="label.01">{sec.title}</styled.span>
            {sec.rows.map((r, i) => (
              <InfoCardRow key={`${i}:${r.label}`} title={r.label} value={r.value} />
            ))}
          </Stack>
        ))}
        {error && <Callout variant="error">{error}</Callout>}
        <HStack gap="space.03">
          <Button flex={1} variant="outline" onClick={() => setPending(null)}>
            Cancel
          </Button>
          <Button
            flex={1}
            aria-busy={busy}
            disabled={busy}
            onClick={confirm}
            data-testid="dm-confirm-send"
          >
            Confirm
          </Button>
        </HStack>
      </Stack>
    </Sheet>
  ) : null;

  return { prepare, busy, error: pending ? null : error, sheet };
}
