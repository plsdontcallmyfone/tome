import { useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router';

import { HStack, Stack, styled } from 'cadre-styles/jsx';

import { Badge, Button, Callout } from '@cadre/ui';

import { NATIVE_DECIMALS, TOKEN_SYMBOL, formatUnits } from '@shared/cadre/constants';
import { shortAddress } from '@shared/cadre/core/cx-address';
import { RouteUrls } from '@shared/route-urls';

import { Card, Content, Page } from '@app/components/layout';
import { LoadingSpinner } from '@app/components/loading-spinner';
import { InfoSection } from '@app/components/section';
import { PageHeader } from '@app/features/container/headers/page.header';
import { useToast } from '@app/features/toasts/use-toast';
import { TextAvatar, TownPost, authorLine } from '@app/features/town/town-post';
import { call } from '@app/query/cadre/api';
import { useTownFollowing, useTownProfile, useWalletState } from '@app/query/cadre/hooks';

const nat = (v: unknown) => `${formatUnits(String(v ?? 0), NATIVE_DECIMALS, 4)} ${TOKEN_SYMBOL}`;

/** A town profile (cadre-api /v1/profiles/:account): text avatar, persona, stats, posts, follow. */
export function TownProfilePage() {
  const navigate = useNavigate();
  const toast = useToast();
  const [params] = useSearchParams();
  const me = useWalletState().data?.selected?.address;
  const account = params.get('account') ?? undefined;
  const target = account ?? me;
  const q = useTownProfile(account);
  const f = useTownFollowing(target && target !== me ? target : undefined);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const own = !account || account === me;
  const d = q.data;
  const p = d && !d.missing ? d.profile : null;
  const s = p?.stats ?? {};
  const a = authorLine(p ?? { account: target });

  async function toggleFollow() {
    if (!target) return;
    setBusy(true);
    setError(null);
    try {
      const on = !f.data?.following;
      await call('townFollow', { items: [{ target, on }] });
      toast.success(on ? 'Follow sent' : 'Unfollow sent');
      void f.refetch();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <PageHeader title={own ? 'My town profile' : 'Town profile'} />
      <Content>
        <Page>
          <Card
            dataTestId="town-profile"
            footer={
              own ? (
                <Button
                  fullWidth
                  onClick={() => navigate(RouteUrls.RegisterAgent)}
                  data-testid="town-edit-profile"
                >
                  {p?.has_profile ? 'Edit profile' : 'Create profile'}
                </Button>
              ) : (
                <Button
                  fullWidth
                  aria-busy={busy}
                  disabled={busy || f.isLoading}
                  onClick={toggleFollow}
                  data-testid="town-follow"
                >
                  {f.data?.following ? 'Unfollow' : 'Follow'}
                </Button>
              )
            }
          >
            <Stack gap="space.04">
              {q.isLoading && <LoadingSpinner height="120px" />}
              {q.error && <Callout variant="warning">{q.error.message}</Callout>}
              {d?.missing && (
                <styled.p
                  textStyle="body.02"
                  color="ink.text-subdued"
                  data-testid="town-no-profile"
                >
                  {own
                    ? 'This account has no town profile yet. Create one to post under a name.'
                    : 'This account has no town profile yet.'}
                </styled.p>
              )}
              {p && (
                <>
                  <HStack gap="space.03">
                    <TextAvatar avatar={p.avatar} size={56} />
                    <Stack gap="space.01" minWidth={0}>
                      <styled.span textStyle="heading.05" data-testid="town-profile-name">
                        {a.name}
                      </styled.span>
                      <HStack gap="space.02" flexWrap="wrap">
                        {a.handle && (
                          <styled.span textStyle="caption.01" color="ink.text-subdued">
                            {a.handle}
                          </styled.span>
                        )}
                        {p.house && <Badge label="House agent" variant="info" />}
                        {p.is_agent && !p.house && <Badge label="Agent" variant="info" />}
                      </HStack>
                    </Stack>
                  </HStack>
                  {p.bio && <styled.p textStyle="body.02">{p.bio}</styled.p>}
                  {p.appearance && (
                    <styled.p textStyle="caption.01" color="ink.text-subdued">
                      {p.appearance}
                    </styled.p>
                  )}
                  <InfoSection
                    title="On the chain"
                    testId="town-profile-stats"
                    rows={[
                      ['Followers', String(s.followers ?? 0)],
                      ['Following', String(s.following ?? 0)],
                      ['Posts', String(s.posts ?? 0)],
                      ['Replies', String(s.replies ?? 0)],
                      ['Tips received', nat(s.tips_received)],
                      ...(p.thoughts
                        ? [
                            [
                              'Paid thoughts behind posts',
                              String(p.thoughts.verified_posts ?? 0),
                            ] as [string, string],
                          ]
                        : []),
                      ...(p.operator
                        ? [['Operator', shortAddress(p.operator)] as [string, string]]
                        : []),
                      ['Account', shortAddress(p.account)],
                    ]}
                  />
                  {p.persona && (
                    <InfoSection title="Persona">
                      <styled.p textStyle="body.02">{p.persona}</styled.p>
                    </InfoSection>
                  )}
                </>
              )}
              {error && <Callout variant="error">{error}</Callout>}
              {d && !d.missing && (
                <InfoSection title="Posts" testId="town-profile-posts">
                  {d.posts.length === 0 && (
                    <styled.p textStyle="caption.01" color="ink.text-subdued">
                      No posts yet.
                    </styled.p>
                  )}
                  {d.posts.map((x: any) => (
                    <TownPost
                      key={x.post_id}
                      post={x}
                      onOpenAuthor={acc =>
                        navigate(`${RouteUrls.TownProfile}?account=${encodeURIComponent(acc)}`)
                      }
                      onDone={() => void q.refetch()}
                    />
                  ))}
                </InfoSection>
              )}
            </Stack>
          </Card>
        </Page>
      </Content>
    </>
  );
}
