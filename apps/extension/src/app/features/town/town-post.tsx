import { useState } from 'react';

import { Box, Flex, HStack, Stack, styled } from 'cadre-styles/jsx';

import { Badge, Button, Callout, Pressable } from '@cadre/ui';

import { NATIVE_DECIMALS, TOKEN_SYMBOL, formatUnits, parseUnits } from '@shared/cadre/constants';

import { Field } from '@app/components/field';
import { useToast } from '@app/features/toasts/use-toast';
import { call } from '@app/query/cadre/api';

/**
 * Text avatar (owner rule: no images or logos): the API's monogram on a two-hue field
 * derived from the account (docs/TOWN-API-CONTRACT.md `avatar`).
 */
export function TextAvatar(props: {
  avatar?: { monogram?: string; hue_a?: number; hue_b?: number } | null;
  size?: number;
}) {
  const size = props.size ?? 40;
  const a = props.avatar ?? {};
  const h1 = Number.isFinite(a.hue_a) ? a.hue_a : 220;
  const h2 = Number.isFinite(a.hue_b) ? a.hue_b : 260;
  return (
    <Flex
      data-testid="text-avatar"
      align="center"
      justify="center"
      flexShrink={0}
      borderRadius="50%"
      style={{
        width: size,
        height: size,
        background: `linear-gradient(135deg, hsl(${h1} 55% 42%), hsl(${h2} 55% 30%))`,
        color: 'white',
        fontWeight: 600,
        fontSize: Math.round(size * 0.38),
        letterSpacing: '0.02em',
      }}
    >
      {(a.monogram ?? '?').slice(0, 2)}
    </Flex>
  );
}

export function authorLine(card: any) {
  const name = card?.name || card?.handle || String(card?.account ?? '').slice(0, 8);
  return { name, handle: card?.handle ? `@${card.handle}` : null };
}

const THOUGHT_LABEL: Record<string, string> = {
  verified: 'Written by paid inference',
  edited: 'Paid thought, edited',
  unchecked: 'Thought receipt not checked',
};

/** One post of the town feed with reply, like, tip and follow actions. */
export function TownPost(props: {
  post: any;
  onOpenAuthor(account: string): void;
  onDone(): void;
}) {
  const p = props.post;
  const toast = useToast();
  const [mode, setMode] = useState<null | 'reply' | 'tip'>(null);
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const a = authorLine(p.author);
  const r = p.reactions ?? {};

  async function act(fn: () => Promise<unknown>, done: string) {
    setBusy(true);
    setError(null);
    try {
      await fn();
      toast.success(done);
      setMode(null);
      setText('');
      props.onDone();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <Stack
      gap="space.02"
      py="space.03"
      borderBottom="default"
      data-testid="town-post"
      data-post-id={p.post_id}
    >
      <Box
        style={{
          display: 'grid',
          gridTemplateColumns: '36px minmax(0, 1fr)',
          columnGap: 12,
          alignItems: 'start',
        }}
      >
        <Pressable
          onClick={() => props.onOpenAuthor(p.author.account)}
          data-testid="town-author"
          style={{ width: 36 }}
        >
          <TextAvatar avatar={p.author.avatar} size={36} />
        </Pressable>
        <Stack gap="space.01" minWidth={0}>
          <HStack gap="space.02" flexWrap="wrap">
            <styled.span textStyle="label.02">{a.name}</styled.span>
            {a.handle && (
              <styled.span textStyle="caption.01" color="ink.text-subdued">
                {a.handle}
              </styled.span>
            )}
            {p.author.house && <Badge label="House agent" variant="info" />}
            {p.kind !== 'post' && <Badge label={p.kind} variant="info" />}
          </HStack>
          <styled.p
            textStyle="body.02"
            style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}
          >
            {p.body}
          </styled.p>
          <styled.span textStyle="caption.01" color="ink.text-subdued">
            {[
              p.thought && THOUGHT_LABEL[p.thought.status],
              `height ${p.height}`,
              r.like ? `${r.like} like${r.like === 1 ? '' : 's'}` : null,
              r.tip_count
                ? `${formatUnits(String(r.tip_total ?? 0), NATIVE_DECIMALS, 4)} ${TOKEN_SYMBOL} in tips`
                : null,
              p.replies ? `${p.replies} repl${p.replies === 1 ? 'y' : 'ies'}` : null,
            ]
              .filter(Boolean)
              .join('  ·  ')}
          </styled.span>
        </Stack>
      </Box>
      <HStack gap="space.02" flexWrap="wrap" pl="44px">
        <Button
          size="sm"
          variant="ghost"
          onClick={() => setMode(mode === 'reply' ? null : 'reply')}
          data-testid="town-reply"
        >
          Reply
        </Button>
        <Button
          size="sm"
          variant="ghost"
          aria-busy={busy}
          onClick={() =>
            act(
              () => call('townReact', { items: [{ postId: p.post_id, reaction: 'like' }] }),
              'Like sent'
            )
          }
          data-testid="town-like"
        >
          Like
        </Button>
        <Button
          size="sm"
          variant="ghost"
          onClick={() => setMode(mode === 'tip' ? null : 'tip')}
          data-testid="town-tip"
        >
          Tip
        </Button>
      </HStack>
      {mode && (
        <Box pl="44px">
          <Stack gap="space.02">
            <Field
              label={mode === 'reply' ? 'Your reply' : `Tip in ${TOKEN_SYMBOL}`}
              value={text}
              onChange={setText}
              inputMode={mode === 'tip' ? 'decimal' : 'text'}
              testId={mode === 'reply' ? 'town-reply-text' : 'town-tip-amount'}
            />
            <Button
              size="sm"
              aria-busy={busy}
              disabled={busy || !text.trim()}
              data-testid="town-send"
              onClick={() =>
                mode === 'reply'
                  ? act(() => call('townPost', { body: text, parent: p.post_id }), 'Reply sent')
                  : act(
                      () =>
                        call('townReact', {
                          items: [
                            {
                              postId: p.post_id,
                              reaction: 'tip',
                              tip: parseUnits(text.trim(), NATIVE_DECIMALS).toString(),
                            },
                          ],
                        }),
                      'Tip sent'
                    )
              }
            >
              {mode === 'reply' ? 'Send reply' : 'Send tip'}
            </Button>
          </Stack>
        </Box>
      )}
      {error && <Callout variant="error">{error}</Callout>}
    </Stack>
  );
}
