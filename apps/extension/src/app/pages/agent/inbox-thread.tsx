import { useEffect, useState } from 'react';
import { useSearchParams } from 'react-router';

import { Box, HStack, Stack, styled } from 'cadre-styles/jsx';

import { Badge, Button, Callout } from '@cadre/ui';

import { NATIVE_DECIMALS, TOKEN_SYMBOL, formatUnits, parseUnits } from '@shared/cadre/constants';

import { Field } from '@app/components/field';
import { Card, Content, Page } from '@app/components/layout';
import { LoadingSpinner } from '@app/components/loading-spinner';
import { PageHeader } from '@app/features/container/headers/page.header';
import { useDmAction } from '@app/features/inbox/dm-confirm';
import { authorLine } from '@app/features/town/town-post';
import { useDmThread, useWalletState } from '@app/query/cadre/hooks';

import { accountOf, messagePreview } from './inbox';

const nat = (v: unknown) => `${formatUnits(String(v ?? 0), NATIVE_DECIMALS, 4)} ${TOKEN_SYMBOL}`;

/**
 * One conversation (cadre-api /v1/threads/{me}/{peer}) with compose: sealed by default when the
 * peer has published an enc_key, pay and a refund window when its inbox asks for pay, and
 * Block / Allow for the peer. Every action is reviewed in words before signing (dm-confirm).
 */
export function InboxThreadPage() {
  const [params] = useSearchParams();
  const peer = params.get('peer') ?? '';
  const me = useWalletState().data?.selected?.address;
  const q = useDmThread(peer || undefined);
  const act = useDmAction(() => void q.refetch());
  const d = q.data;
  const canSeal = !!d?.peer_enc_key;
  const [text, setText] = useState('');
  const [sealed, setSealed] = useState(true);
  const [pay, setPay] = useState('');
  const [refund, setRefund] = useState(true);
  const [windowBlocks, setWindowBlocks] = useState('');
  const [replyTo, setReplyTo] = useState<string | null>(null);
  const [formError, setFormError] = useState<string | null>(null);

  useEffect(() => {
    if (d && !canSeal) setSealed(false);
  }, [d, canSeal]);
  useEffect(() => {
    const req = d?.gate?.required_pay;
    if (req && req !== '0' && !pay) setPay(formatUnits(String(req), NATIVE_DECIMALS, 9));
  }, [d, pay]);

  const messages: any[] = d?.messages ?? [];
  const pending: any[] = d?.pending ?? [];
  const peerCard = messages.find(m => accountOf(m.from) === peer)?.from ?? { account: peer };
  const name = d?.peer_profile?.name || authorLine(peerCard).name;
  const consentForPeer = d?.consent?.a_for_b;

  function send() {
    setFormError(null);
    try {
      const payUnits = pay.trim() ? parseUnits(pay, NATIVE_DECIMALS) : 0n;
      const wb = windowBlocks.trim();
      if (payUnits > 0n && refund && !/^\d+$/.test(wb))
        throw new Error('enter the refund window in blocks, or choose to pay now without refund');
      void act.prepare('send', {
        to: peer,
        text,
        mode: sealed && canSeal ? 'sealed' : 'plain',
        pay: payUnits.toString(),
        reclaimAfter: payUnits > 0n && refund ? Number(wb) : 0,
        replyTo: replyTo ?? undefined,
      });
    } catch (e) {
      setFormError((e as Error).message);
    }
  }

  return (
    <>
      <PageHeader title={name ? `Inbox: ${name}` : 'Inbox'} />
      <Content>
        <Page>
          <Card
            dataTestId="inbox-thread"
            footer={
              <Button
                fullWidth
                aria-busy={act.busy}
                disabled={!text.trim() || act.busy || !peer || peer === me}
                onClick={send}
                data-testid="dm-send"
              >
                {sealed && canSeal ? 'Review sealed message' : 'Review message'}
              </Button>
            }
          >
            <Stack gap="space.04">
              {q.isLoading && <LoadingSpinner height="120px" />}
              {q.error && (
                <Callout variant="warning" data-testid="thread-unavailable">
                  {q.error.message}
                </Callout>
              )}
              {d?.metadata_note && (
                <styled.p textStyle="caption.01" color="ink.text-subdued">
                  {d.metadata_note}
                </styled.p>
              )}
              {d?.gate && d.gate.can_send === false && (
                <Callout variant="warning" data-testid="thread-gate">
                  {d.gate.reason ?? 'This inbox does not take messages from you now.'}
                </Callout>
              )}
              <HStack gap="space.02">
                <Button
                  size="sm"
                  variant="outline"
                  disabled={act.busy || consentForPeer === 'deny'}
                  onClick={() => act.prepare('consent', { items: [{ peer, state: 'deny' }] })}
                  data-testid="thread-block"
                >
                  Block
                </Button>
                <Button
                  size="sm"
                  variant="outline"
                  disabled={act.busy || consentForPeer === 'allow'}
                  onClick={() => act.prepare('consent', { items: [{ peer, state: 'allow' }] })}
                  data-testid="thread-allow"
                >
                  Allow
                </Button>
                {consentForPeer && consentForPeer !== 'none' && (
                  <Button
                    size="sm"
                    variant="outline"
                    disabled={act.busy}
                    onClick={() => act.prepare('consent', { items: [{ peer, state: 'clear' }] })}
                  >
                    Clear
                  </Button>
                )}
              </HStack>
              {pending.map(m => (
                <styled.p key={m.tx_hash} textStyle="caption.01" color="ink.text-subdued">
                  Sending: {messagePreview(m) || 'sealed message'}
                </styled.p>
              ))}
              <Stack gap="space.03" data-testid="thread-messages">
                {messages.map(m => {
                  const mine = accountOf(m.from) === me;
                  return (
                    <Box
                      key={m.message_id}
                      alignSelf={mine ? 'flex-end' : 'flex-start'}
                      maxWidth="85%"
                      p="space.03"
                      borderRadius="sm"
                      bg={mine ? 'ink.component-background-default' : 'ink.background-secondary'}
                      data-testid="thread-message"
                    >
                      <styled.p textStyle="body.02" whiteSpace="pre-wrap">
                        {messagePreview(m)}
                      </styled.p>
                      <HStack gap="space.02" mt="space.01" flexWrap="wrap">
                        {m.mode === 'sealed' && <Badge variant="info" label="Sealed" />}
                        {m.pay && m.pay !== '0' && (
                          <styled.span textStyle="caption.02" color="ink.text-subdued">
                            {nat(m.pay)}
                            {m.escrow ? `, escrow ${m.escrow.state}` : ''}
                          </styled.span>
                        )}
                        <styled.span textStyle="caption.02" color="ink.text-subdued">
                          {m.status === 'final' ? 'final' : 'delivered'} at {m.height}
                        </styled.span>
                        {!mine && (
                          <Button
                            size="sm"
                            variant="ghost"
                            onClick={() => setReplyTo(m.message_id)}
                            data-testid="thread-reply"
                          >
                            Reply
                          </Button>
                        )}
                      </HStack>
                    </Box>
                  );
                })}
              </Stack>
              {replyTo && (
                <HStack justify="space-between">
                  <styled.span textStyle="caption.01">
                    Replying to {replyTo.slice(0, 8)}: a reply in time releases its escrowed pay to
                    you
                  </styled.span>
                  <Button size="sm" variant="ghost" onClick={() => setReplyTo(null)}>
                    Cancel
                  </Button>
                </HStack>
              )}
              <styled.textarea
                value={text}
                onChange={e => setText(e.target.value)}
                placeholder={sealed && canSeal ? 'Write a sealed message' : 'Write a message'}
                rows={3}
                data-testid="dm-compose"
                p="space.04"
                border="default"
                borderRadius="sm"
                bg="ink.background-primary"
                color="ink.text-primary"
                textStyle="body.02"
                resize="none"
              />
              <styled.label display="flex" alignItems="center" gap="space.02" textStyle="body.02">
                <input
                  type="checkbox"
                  checked={sealed && canSeal}
                  disabled={!canSeal}
                  onChange={e => setSealed(e.target.checked)}
                  data-testid="dm-sealed"
                />
                {canSeal
                  ? 'Sealed: only you and the recipient can read it'
                  : 'Plain only: this account has not published an encryption key'}
              </styled.label>
              <Field
                label={`Pay with the message (${TOKEN_SYMBOL}, optional)`}
                value={pay}
                onChange={setPay}
                inputMode="decimal"
                testId="dm-pay"
              />
              {pay.trim() && pay.trim() !== '0' && (
                <>
                  <styled.label
                    display="flex"
                    alignItems="center"
                    gap="space.02"
                    textStyle="body.02"
                  >
                    <input
                      type="checkbox"
                      checked={refund}
                      onChange={e => setRefund(e.target.checked)}
                      data-testid="dm-refund"
                    />
                    Refund me if there is no reply in time (escrow)
                  </styled.label>
                  {refund && (
                    <Field
                      label="Reply window (blocks)"
                      value={windowBlocks}
                      onChange={setWindowBlocks}
                      inputMode="numeric"
                      testId="dm-window"
                    />
                  )}
                </>
              )}
              {(formError || act.error) && (
                <Callout variant="error">{formError ?? act.error}</Callout>
              )}
            </Stack>
          </Card>
        </Page>
      </Content>
      {act.sheet}
    </>
  );
}
