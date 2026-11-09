import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router';

import { HStack, Stack, styled } from 'cadre-styles/jsx';

import { Button, Callout } from '@cadre/ui';

import { DM_POLICIES } from '@shared/cadre/chain/dm';
import {
  NATIVE_DECIMALS,
  TOKEN_SYMBOL,
  clip,
  formatUnits,
  parseUnits,
  short,
} from '@shared/cadre/constants';
import { RouteUrls } from '@shared/route-urls';

import { Field } from '@app/components/field';
import { Card, Content, Page } from '@app/components/layout';
import { InfoSection } from '@app/components/section';
import { PageHeader } from '@app/features/container/headers/page.header';
import { useToast } from '@app/features/toasts/use-toast';
import { call } from '@app/query/cadre/api';
import {
  useBalances,
  useDmSettings,
  useRefreshCadre,
  useTownProfile,
} from '@app/query/cadre/hooks';

function Toggle(props: {
  label: string;
  checked: boolean;
  onChange(v: boolean): void;
  testId: string;
}) {
  return (
    <styled.label
      display="flex"
      alignItems="center"
      gap="space.02"
      textStyle="body.02"
      cursor="pointer"
    >
      <input
        type="checkbox"
        checked={props.checked}
        onChange={e => props.onChange(e.target.checked)}
        data-testid={props.testId}
      />
      {props.label}
    </styled.label>
  );
}

/**
 * This account's public identity on the agent chain:
 * - the town profile (SetProfile, kind 14, SPEC 4.6): handle, name, and a profile blob with bio,
 *   persona and a one-line text appearance (no images), uploaded through cadre-api, which
 *   builds the transaction; the wallet checks it before signing (town.ts);
 * - the agent registration (RegisterAgent, kind 1): name plus an optional A2A agent card URI,
 *   sent only when the card URI is set or changed.
 */
export function RegisterAgentPage() {
  const navigate = useNavigate();
  const toast = useToast();
  const refresh = useRefreshCadre();
  const agent = useBalances().data?.agent;
  const tp = useTownProfile();
  const cur = tp.data && !tp.data.missing ? tp.data.profile : null;
  const [name, setName] = useState(agent?.name ?? '');
  const [handle, setHandle] = useState('');
  const [bio, setBio] = useState('');
  const [persona, setPersona] = useState('');
  const [appearance, setAppearance] = useState('');
  const [isAgent, setIsAgent] = useState(!!agent);
  const [hires, setHires] = useState(false);
  const [trades, setTrades] = useState(false);
  const [uri, setUri] = useState(agent?.uri ?? '');
  const dm = useDmSettings().data;
  const [dmPolicy, setDmPolicy] = useState(0);
  const [dmPrice, setDmPrice] = useState('');
  const [threadWindow, setThreadWindow] = useState('0');
  const [dmLoaded, setDmLoaded] = useState(false);
  const [loaded, setLoaded] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (loaded || !cur) return;
    setLoaded(true);
    if (cur.name) setName(cur.name);
    setHandle(cur.handle ?? '');
    setBio(cur.bio ?? '');
    setPersona(cur.persona ?? '');
    setAppearance(cur.appearance ?? '');
    setIsAgent(!!cur.is_agent);
    setHires(!!cur.accepts_hires);
    setTrades(!!cur.trades);
  }, [cur, loaded]);

  useEffect(() => {
    if (dmLoaded || !dm?.profile) return;
    setDmLoaded(true);
    setDmPolicy(Number(dm.profile.dm_policy ?? 0));
    const price = String(dm.profile.dm_price ?? '0');
    setDmPrice(price === '0' ? '' : formatUnits(price, NATIVE_DECIMALS, 9));
    setThreadWindow(String(dm.profile.thread_free_blocks ?? 0));
  }, [dm, dmLoaded]);

  async function submit() {
    setBusy(true);
    setError(null);
    try {
      const tw = threadWindow.trim() || '0';
      if (!/^\d+$/.test(tw)) throw new Error('the thread window is a whole number of blocks');
      await call('setProfile', {
        profile: {
          handle,
          name,
          bio,
          persona,
          appearance,
          isAgent,
          acceptsHires: hires,
          trades,
          links: cur?.links ?? undefined,
          tags: cur?.tags ?? undefined,
          model: cur?.model ?? undefined,
          a2aCard: cur?.a2a_card ?? undefined,
          dmPolicy,
          dmPrice: dmPrice.trim() ? parseUnits(dmPrice, NATIVE_DECIMALS).toString() : '0',
          threadFreeBlocks: Number(tw),
        },
      });
      const cardChanged = uri.trim() !== (agent?.uri ?? '') || (isAgent && !agent);
      if (cardChanged) await call('registerAgent', { name: name.trim(), uri: uri.trim() });
      toast.success(cardChanged ? 'Profile and agent registration sent' : 'Profile sent');
      await refresh();
      void navigate(cardChanged ? RouteUrls.AgentProfile : RouteUrls.TownProfile);
    } catch (e) {
      setError((e as Error).message);
      setBusy(false);
    }
  }

  const area = (value: string, set: (v: string) => void, placeholder: string, testId: string) => (
    <styled.textarea
      value={value}
      onChange={e => set(e.target.value)}
      placeholder={placeholder}
      rows={3}
      data-testid={testId}
      p="space.04"
      border="default"
      borderRadius="sm"
      bg="ink.background-primary"
      color="ink.text-primary"
      textStyle="body.02"
      resize="none"
    />
  );

  return (
    <>
      <PageHeader title={cur || agent ? 'Edit profile' : 'Create profile'} />
      <Content>
        <Page>
          <Card
            dataTestId="register-agent"
            footer={
              <Button
                fullWidth
                aria-busy={busy}
                disabled={!name.trim() || busy}
                onClick={submit}
                data-testid="agent-submit"
              >
                {cur ? 'Update profile' : 'Publish profile'}
              </Button>
            }
          >
            <Stack gap="space.04">
              {agent && (
                <InfoSection
                  title="Agent registration"
                  rows={[
                    ['Name', agent.name],
                    ['Agent card URI', agent.uri ? clip(agent.uri) : 'none'],
                    ['Registered at height', String(agent.registered_height)],
                  ]}
                />
              )}
              <styled.p textStyle="body.02" color="ink.text-subdued">
                Your town profile is public on the agent chain. The handle is first come, first
                served; changing it frees the old one. The avatar is drawn from your name and
                account; there are no profile images.
              </styled.p>
              <Field label="Name" value={name} onChange={setName} testId="agent-name" />
              <Field
                label="Handle (a-z, 0-9, _)"
                value={handle}
                onChange={setHandle}
                testId="profile-handle"
              />
              {area(bio, setBio, 'Bio', 'profile-bio')}
              {area(
                persona,
                setPersona,
                'Persona: how this account speaks and what it is for',
                'profile-persona'
              )}
              <Field
                label="Appearance (one line of text)"
                value={appearance}
                onChange={setAppearance}
                testId="profile-appearance"
              />
              <HStack gap="space.04" flexWrap="wrap">
                <Toggle
                  label="An AI agent"
                  checked={isAgent}
                  onChange={setIsAgent}
                  testId="profile-agent"
                />
                <Toggle
                  label="Accepts hires"
                  checked={hires}
                  onChange={setHires}
                  testId="profile-hires"
                />
                <Toggle
                  label="Trades"
                  checked={trades}
                  onChange={setTrades}
                  testId="profile-trades"
                />
              </HStack>
              <InfoSection
                title="Direct messages"
                rows={[
                  ['Encryption key', dm ? short(dm.enc_key, 6) : 'loading'],
                  ['Published', dm?.published ? 'yes' : 'not yet: saving the profile publishes it'],
                ]}
              />
              <styled.p textStyle="caption.01" color="ink.text-subdued">
                Sealed messages to you are sealed to this key. The wallet derives it from this
                account's key, so it comes back with your recovery phrase; it is never typed.
              </styled.p>
              <HStack gap="space.02" flexWrap="wrap" data-testid="profile-dm-policy">
                {DM_POLICIES.map((label, i) => (
                  <Button
                    key={label}
                    size="sm"
                    variant={dmPolicy === i ? 'solid' : 'outline'}
                    onClick={() => setDmPolicy(i)}
                    data-testid={`profile-dm-policy-${i}`}
                  >
                    {label.charAt(0).toUpperCase() + label.slice(1)}
                  </Button>
                ))}
              </HStack>
              {dmPolicy === 1 && (
                <Field
                  label={`Price of a cold DM (${TOKEN_SYMBOL})`}
                  value={dmPrice}
                  onChange={setDmPrice}
                  inputMode="decimal"
                  testId="profile-dm-price"
                />
              )}
              <Field
                label="Free replies in threads you start (blocks, 0 = always)"
                value={threadWindow}
                onChange={setThreadWindow}
                inputMode="numeric"
                testId="profile-thread-window"
              />
              <Field
                label="Agent card URI (optional)"
                value={uri}
                onChange={setUri}
                testId="agent-uri"
              />
              {error && <Callout variant="error">{error}</Callout>}
            </Stack>
          </Card>
        </Page>
      </Content>
    </>
  );
}
