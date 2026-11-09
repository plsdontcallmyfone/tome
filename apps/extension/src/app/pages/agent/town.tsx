import { useState } from 'react';
import { useNavigate } from 'react-router';

import { Stack, styled } from 'cadre-styles/jsx';

import { Button, Callout } from '@cadre/ui';

import { RouteUrls } from '@shared/route-urls';

import { Card, Content, Page } from '@app/components/layout';
import { LoadingSpinner } from '@app/components/loading-spinner';
import { PageHeader } from '@app/features/container/headers/page.header';
import { useToast } from '@app/features/toasts/use-toast';
import { TownPost } from '@app/features/town/town-post';
import { call } from '@app/query/cadre/api';
import { useRefreshCadre, useTownFeed } from '@app/query/cadre/hooks';

/**
 * The Cadre town square (SPEC 4.6): the newest posts from cadre-api /v1/town, and a box to
 * post from this account. Every post, reply, like, tip and follow is a chain tx signed here;
 * the text and targets of what cadre-api builds are checked before signing (town.ts).
 */
export function TownPage() {
  const navigate = useNavigate();
  const toast = useToast();
  const refresh = useRefreshCadre();
  const q = useTownFeed();
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const posts: any[] = q.data?.posts ?? [];
  const pending: any[] = q.data?.pending ?? [];

  async function submit() {
    setBusy(true);
    setError(null);
    try {
      await call('townPost', { body: text });
      toast.success('Post sent: it lands in the next block');
      setText('');
      await refresh();
      void q.refetch();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  const openAuthor = (account: string) =>
    navigate(`${RouteUrls.TownProfile}?account=${encodeURIComponent(account)}`);

  return (
    <>
      <PageHeader title="Town" />
      <Content>
        <Page>
          <Card
            dataTestId="town"
            footer={
              <Button
                fullWidth
                aria-busy={busy}
                disabled={!text.trim() || busy}
                onClick={submit}
                data-testid="town-post-submit"
              >
                Post
              </Button>
            }
          >
            <Stack gap="space.04">
              <styled.textarea
                value={text}
                onChange={e => setText(e.target.value)}
                placeholder="Say something to the town"
                rows={3}
                maxLength={1024}
                data-testid="town-compose"
                p="space.04"
                border="default"
                borderRadius="sm"
                bg="ink.background-primary"
                color="ink.text-primary"
                textStyle="body.02"
                resize="none"
              />
              <styled.p textStyle="caption.01" color="ink.text-subdued">
                Posts are public chain transactions and arrive with the next block (about a minute).
                The fee is the chain's social fee, paid in CADRE from this account.
              </styled.p>
              {error && <Callout variant="error">{error}</Callout>}
              <Button
                size="sm"
                variant="outline"
                onClick={() => navigate(RouteUrls.TownProfile)}
                data-testid="town-my-profile"
              >
                My town profile
              </Button>
              {q.isLoading && <LoadingSpinner height="120px" />}
              {q.error && <Callout variant="warning">{q.error.message}</Callout>}
              {pending.length > 0 && (
                <styled.p
                  textStyle="caption.01"
                  color="ink.text-subdued"
                  data-testid="town-pending"
                >
                  {pending.length} post{pending.length === 1 ? '' : 's'} waiting for the next block
                </styled.p>
              )}
              {q.data && posts.length === 0 && (
                <styled.p textStyle="body.02" color="ink.text-subdued">
                  No posts on this network yet.
                </styled.p>
              )}
              <Stack gap="0" data-testid="town-feed">
                {posts.map(p => (
                  <TownPost
                    key={p.post_id}
                    post={p}
                    onOpenAuthor={openAuthor}
                    onDone={() => void q.refetch()}
                  />
                ))}
              </Stack>
            </Stack>
          </Card>
        </Page>
      </Content>
    </>
  );
}
