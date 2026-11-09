import { useState } from 'react';
import { useNavigate } from 'react-router';

import { HStack, Stack, styled } from 'cadre-styles/jsx';

import { Badge, Button, Callout, ItemLayout, Pressable, Tabs } from '@cadre/ui';

import { NATIVE_DECIMALS, TOKEN_SYMBOL, formatUnits } from '@shared/cadre/constants';
import { isAddress } from '@shared/cadre/core/bytes';
import { shortAddress } from '@shared/cadre/core/cx-address';
import { RouteUrls } from '@shared/route-urls';

import { Field } from '@app/components/field';
import { Card, Content, Page } from '@app/components/layout';
import { LoadingSpinner } from '@app/components/loading-spinner';
import { InfoSection } from '@app/components/section';
import { PageHeader } from '@app/features/container/headers/page.header';
import { useDmAction } from '@app/features/inbox/dm-confirm';
import { TextAvatar, authorLine } from '@app/features/town/town-post';
import { useDmConsent, useDmInbox } from '@app/query/cadre/hooks';

const nat = (v: unknown) => `${formatUnits(String(v ?? 0), NATIVE_DECIMALS, 4)} ${TOKEN_SYMBOL}`;
const BOXES = [
  { value: 'primary', label: 'Primary' },
  { value: 'requests', label: 'Requests' },
  { value: 'blocked', label: 'Blocked' },
];

export function messagePreview(m: any): string {
  if (!m) return '';
  if (m.mode === 'sealed') {
    if (m.channel) return 'Sealed channel message';
    return m.opened ? (m.text ?? '') : 'Sealed message (not readable with this account)';
  }
  return m.body ?? '';
}

export const accountOf = (card: any): string =>
  typeof card === 'string' ? card : String(card?.account ?? '');

/**
 * On-chain DMs (Cadre repo SPEC 4.10): threads from cadre-api /v1/inbox in Primary / Requests /
 * Blocked, sealed ones opened here with this account's key, paid messages in escrow with
 * Reclaim / Decline, and the consent list (Block / Allow / Clear).
 */
export function InboxPage() {
  const navigate = useNavigate();
  const [box, setBox] = useState('primary');
  const [to, setTo] = useState('');
  const q = useDmInbox(box);
  const consent = useDmConsent();
  const act = useDmAction(() => {
    void q.refetch();
    void consent.refetch();
  });
  const d = q.data;
  const threads: any[] = d?.threads ?? [];
  const pending: any[] = d?.pending ?? [];
  const escOut: any[] = d?.escrows?.out ?? [];
  const escIn: any[] = d?.escrows?.in ?? [];
  const channels: any[] = d?.channels ?? [];
  const openThread = (peer: string) =>
    navigate(`${RouteUrls.InboxThread}?peer=${encodeURIComponent(peer)}`);

  return (
    <>
      <PageHeader title="Inbox" />
      <Content>
        <Page>
          <Card dataTestId="inbox">
            <Stack gap="space.04">
              <HStack gap="space.03" alignItems="flex-end">
                <Stack flex={1}>
                  <Field
                    label="Message an account (address)"
                    value={to}
                    onChange={setTo}
                    testId="inbox-new-to"
                  />
                </Stack>
                <Button
                  size="sm"
                  disabled={!isAddress(to)}
                  onClick={() => openThread(to.trim())}
                  data-testid="inbox-new-open"
                >
                  Write
                </Button>
              </HStack>
              <Tabs.Root value={box} onValueChange={setBox}>
                <Tabs.List>
                  {BOXES.map(b => (
                    <Tabs.Trigger
                      key={b.value}
                      value={b.value}
                      data-testid={`inbox-box-${b.value}`}
                    >
                      {b.label}
                    </Tabs.Trigger>
                  ))}
                </Tabs.List>
              </Tabs.Root>
              {q.isLoading && <LoadingSpinner height="120px" />}
              {q.error && (
                <Callout variant="warning" data-testid="inbox-unavailable">
                  {q.error.message}
                </Callout>
              )}
              {d?.metadata_note && (
                <styled.p textStyle="caption.01" color="ink.text-subdued">
                  {d.metadata_note}
                </styled.p>
              )}
              {pending.length > 0 && (
                <styled.p
                  textStyle="caption.01"
                  color="ink.text-subdued"
                  data-testid="inbox-pending"
                >
                  {pending.length} message{pending.length === 1 ? '' : 's'} sending (waiting for the
                  next block)
                </styled.p>
              )}
              {d && threads.length === 0 && (
                <styled.p textStyle="body.02" color="ink.text-subdued">
                  No conversations here yet.
                </styled.p>
              )}
              <Stack gap="0" data-testid="inbox-threads">
                {threads.map(t => {
                  const peer = accountOf(t.peer);
                  const a = authorLine(t.peer);
                  return (
                    <Pressable
                      key={peer}
                      my="space.02"
                      onClick={() => openThread(peer)}
                      data-testid="inbox-thread"
                    >
                      <ItemLayout
                        img={<TextAvatar avatar={t.peer?.avatar} size={36} />}
                        titleLeft={a.name}
                        captionLeft={messagePreview(t.last).slice(0, 80)}
                        titleRight={
                          t.sealed ? <Badge variant="info" label="Sealed" /> : `${t.count ?? ''}`
                        }
                        captionRight={
                          t.unanswered_paid ? `${t.unanswered_paid} paid, unanswered` : undefined
                        }
                      />
                    </Pressable>
                  );
                })}
              </Stack>

              {(escOut.length > 0 || escIn.length > 0) && (
                <InfoSection title="Paid messages in escrow" testId="inbox-escrows">
                  {escOut.map(e => (
                    <HStack key={e.message_id} justify="space-between" data-testid="escrow-out">
                      <styled.span textStyle="body.02">
                        {nat(e.pay)} to {shortAddress(accountOf(e.to))}:{' '}
                        {e.state === 'expired'
                          ? 'no reply in time, yours to reclaim'
                          : `refund in ${e.blocks_left} blocks if no reply`}
                      </styled.span>
                      {e.state === 'expired' && (
                        <Button
                          size="sm"
                          variant="outline"
                          disabled={act.busy}
                          onClick={() => act.prepare('reclaim', { messageId: e.message_id })}
                          data-testid="escrow-reclaim"
                        >
                          Reclaim
                        </Button>
                      )}
                    </HStack>
                  ))}
                  {escIn.map(e => (
                    <HStack key={e.message_id} justify="space-between" data-testid="escrow-in">
                      <styled.span textStyle="body.02">
                        {nat(e.pay)} from {shortAddress(accountOf(e.from))}:{' '}
                        {e.state === 'open'
                          ? `reply within ${e.blocks_left} blocks to earn it`
                          : 'reply window over'}
                      </styled.span>
                      {e.state === 'open' && (
                        <Button
                          size="sm"
                          variant="outline"
                          disabled={act.busy}
                          onClick={() => act.prepare('reclaim', { messageId: e.message_id })}
                          data-testid="escrow-decline"
                        >
                          Decline
                        </Button>
                      )}
                    </HStack>
                  ))}
                </InfoSection>
              )}

              {channels.length > 0 && (
                <InfoSection title="Channels" testId="inbox-channels">
                  {channels.map(ch => (
                    <HStack key={ch.channel_id} justify="space-between">
                      <styled.span textStyle="body.02">
                        {ch.name} ({ch.mode}, {ch.members} members)
                      </styled.span>
                      <Button
                        size="sm"
                        variant="outline"
                        disabled={act.busy}
                        onClick={() =>
                          act.prepare('channel-member', { channel: ch.channel_id, action: 'leave' })
                        }
                      >
                        Leave
                      </Button>
                    </HStack>
                  ))}
                </InfoSection>
              )}

              <InfoSection title="Who can message you" testId="inbox-consent">
                {consent.error && (
                  <Callout variant="warning" data-testid="consent-unavailable">
                    {consent.error.message}
                  </Callout>
                )}
                {consent.data &&
                  [...(consent.data.deny ?? []), ...(consent.data.allow ?? [])].length === 0 && (
                    <styled.p textStyle="caption.01" color="ink.text-subdued">
                      Nobody allowed or blocked yet. Block or allow from a conversation.
                    </styled.p>
                  )}
                {(['deny', 'allow'] as const).flatMap(kind =>
                  (consent.data?.[kind] ?? []).map((c: any) => (
                    <HStack
                      key={`${kind}:${accountOf(c)}`}
                      justify="space-between"
                      data-testid={`consent-${kind}`}
                    >
                      <styled.span textStyle="body.02">
                        {kind === 'deny' ? 'Blocked' : 'Allowed'}: {authorLine(c).name}
                      </styled.span>
                      <Button
                        size="sm"
                        variant="outline"
                        disabled={act.busy}
                        onClick={() =>
                          act.prepare('consent', {
                            items: [{ peer: accountOf(c), state: 'clear' }],
                          })
                        }
                        data-testid="consent-clear"
                      >
                        Clear
                      </Button>
                    </HStack>
                  ))
                )}
              </InfoSection>
              {act.error && <Callout variant="error">{act.error}</Callout>}
            </Stack>
          </Card>
        </Page>
      </Content>
      {act.sheet}
    </>
  );
}
