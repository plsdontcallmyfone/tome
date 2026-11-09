import { useState } from 'react';
import { useLocation, useNavigate } from 'react-router';

import { NetworkSelectors } from '@tests/selectors/network.selectors';
import { Stack, styled } from 'cadre-styles/jsx';
import { Form, Formik } from 'formik';

import { Button, Input, Title } from '@cadre/ui';

import { LOCALNET, type Network, SOLANA_CHAINS } from '@shared/cadre/networks';
import { RouteUrls } from '@shared/route-urls';

import { ErrorLabel } from '@app/components/error-label';
import { Card } from '@app/components/layout';
import { call } from '@app/query/cadre/api';
import { useRefreshCadre } from '@app/query/cadre/hooks';

interface NetworkFormProps {
  title: string;
  isEditNetworkMode?: boolean;
}

interface FormValues {
  name: string;
  solanaRpc: string;
  chainRpc: string;
  solanaChain: string;
  bridge: string;
  storefront: string;
  mint: string;
  agentCreditApi: string;
  cadreApi: string;
  siteUrl: string;
  miningPool: string;
  reserve: string;
  rewardScanDepth: string;
}

function toValues(n: Network): FormValues {
  return {
    name: n.name,
    solanaRpc: n.solanaRpc,
    chainRpc: n.chainRpc,
    solanaChain: n.solanaChain,
    bridge: n.programs.bridge,
    storefront: n.programs.storefront,
    mint: n.mint,
    agentCreditApi: n.agentCreditApi ?? '',
    cadreApi: n.cadreApi ?? '',
    siteUrl: n.siteUrl ?? '',
    miningPool: n.miningPool ?? '',
    reserve: n.programs.reserve ?? '',
    rewardScanDepth: String(n.rewardScanDepth),
  };
}

const fields: { name: keyof FormValues; label: string; testId?: string }[] = [
  { name: 'name', label: 'Name', testId: NetworkSelectors.NetworkName },
  { name: 'chainRpc', label: 'Agent chain node RPC', testId: 'network-chain-rpc' },
  { name: 'solanaRpc', label: 'Native RPC', testId: 'network-solana-rpc' },
  { name: 'solanaChain', label: `Native cluster (${SOLANA_CHAINS.join(', ')})` },
  { name: 'bridge', label: 'Bridge contract' },
  { name: 'storefront', label: 'Storefront contract' },
  { name: 'reserve', label: 'Reserve contract (optional)' },
  { name: 'mint', label: 'Token contract (empty: read from the bridge)' },
  { name: 'agentCreditApi', label: 'Agent Credit API URL (optional)', testId: 'network-ac-api' },
  {
    name: 'cadreApi',
    label: 'Cadre API URL (optional: buy, AI, profiles, history)',
    testId: 'network-cadre-api',
  },
  {
    name: 'siteUrl',
    label: 'Cadre site URL (optional, miner installer)',
    testId: 'network-site-url',
  },
  {
    name: 'miningPool',
    label: 'Mining pool URL (optional; empty: the miner mines solo)',
    testId: 'network-mining-pool',
  },
  { name: 'rewardScanDepth', label: 'Blocks scanned for mining rewards' },
];

const ADVANCED = new Set<keyof FormValues>([
  'solanaRpc',
  'solanaChain',
  'bridge',
  'storefront',
  'reserve',
  'mint',
]);

export function NetworkForm({ isEditNetworkMode, title }: NetworkFormProps) {
  const location = useLocation();
  const navigate = useNavigate();
  const refresh = useRefreshCadre();
  const editing = (location.state as { network?: Network } | null)?.network;
  const base: Network = isEditNetworkMode && editing ? editing : { ...LOCALNET, name: '' };
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  // RPC and contract fields stay folded away unless asked for, so the screen names no chain
  const [showAdvanced, setShowAdvanced] = useState(false);

  async function onSubmit(v: FormValues) {
    setLoading(true);
    setError(null);
    try {
      if (!v.name.trim()) throw new Error('Enter a name');
      if (!(SOLANA_CHAINS as readonly string[]).includes(v.solanaChain))
        throw new Error(`Native cluster must be one of ${SOLANA_CHAINS.join(', ')}`);
      const id =
        isEditNetworkMode && editing && !editing.builtin ? editing.id : `custom-${Date.now()}`;
      const network: Network = {
        id,
        name: v.name.trim(),
        solanaChain: v.solanaChain as Network['solanaChain'],
        solanaRpc: v.solanaRpc.trim(),
        chainRpc: v.chainRpc.trim(),
        programs: {
          bridge: v.bridge.trim(),
          storefront: v.storefront.trim(),
          ...(v.reserve.trim() ? { reserve: v.reserve.trim() } : {}),
        },
        mint: v.mint.trim(),
        agentCreditApi: v.agentCreditApi.trim(),
        cadreApi: v.cadreApi.trim(),
        siteUrl: v.siteUrl.trim(),
        miningPool: v.miningPool.trim(),
        rewardScanDepth: Math.max(10, Number(v.rewardScanDepth) || LOCALNET.rewardScanDepth),
      };
      await call('saveNetwork', { network });
      await call('selectNetwork', { id });
      await refresh();
      void navigate(RouteUrls.Home);
    } catch (e) {
      setError((e as Error).message);
      setLoading(false);
    }
  }

  return (
    <Formik initialValues={toValues(base)} onSubmit={onSubmit}>
      {({ handleSubmit, handleChange, values }) => (
        <Card
          footerBorder
          footer={
            <Button
              fullWidth
              aria-busy={loading}
              data-testid={NetworkSelectors.AddNetworkBtn}
              type="submit"
              onClick={() => handleSubmit()}
            >
              {title}
            </Button>
          }
        >
          <Form data-testid={NetworkSelectors.NetworkPageReady}>
            <Stack
              gap="space.05"
              maxWidth="pageWidth"
              px={{ base: 'space.00', sm: 'space.04', md: 'space.05' }}
              my="space.05"
            >
              <styled.span textStyle="body.02">
                A network is an agent-chain node plus a Native RPC with the bridge and storefront
                contracts. Make sure you review and trust the hosts before you add them.
                {isEditNetworkMode && editing?.builtin
                  ? ' Editing a preset saves it as a new custom network.'
                  : ''}
              </styled.span>
              <Title>Endpoints</Title>
              {fields
                .filter(f => !ADVANCED.has(f.name) || showAdvanced)
                .map(f => (
                  <Input.Root key={f.name}>
                    <Input.Label>{f.label}</Input.Label>
                    <Input.Field
                      onChange={handleChange}
                      name={f.name}
                      value={values[f.name]}
                      width="100%"
                      data-testid={f.testId}
                      spellCheck={false}
                    />
                  </Input.Root>
                ))}
              <styled.button
                type="button"
                textStyle="label.02"
                color="ink.text-subdued"
                textAlign="left"
                cursor="pointer"
                data-testid="network-advanced-toggle"
                onClick={() => setShowAdvanced(v => !v)}
              >
                {showAdvanced ? 'Hide advanced settings' : 'Advanced settings (RPC and contracts)'}
              </styled.button>
              {error ? (
                <ErrorLabel data-testid={NetworkSelectors.ErrorText}>{error}</ErrorLabel>
              ) : null}
            </Stack>
          </Form>
        </Card>
      )}
    </Formik>
  );
}
