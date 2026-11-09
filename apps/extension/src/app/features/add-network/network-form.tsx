import { useState } from 'react';
import { useLocation, useNavigate } from 'react-router';

import { Button, Input, Title } from '@kit/ui';
import { NetworkSelectors } from '@tests/selectors/network.selectors';
import { Form, Formik } from 'formik';
import { Stack, styled } from 'kit-styles/jsx';

import { RouteUrls } from '@shared/route-urls';
import { type Network, SOLANA_CHAINS, TESTNET } from '@shared/tome/networks';

import { ErrorLabel } from '@app/components/error-label';
import { Card } from '@app/components/layout';
import { call } from '@app/query/tome/api';
import { useRefreshWallet } from '@app/query/tome/hooks';

interface NetworkFormProps {
  title: string;
  isEditNetworkMode?: boolean;
}

interface FormValues {
  name: string;
  solanaRpc: string;
  solanaChain: string;
  hlApi: string;
  hlNetwork: string;
  tomeApi: string;
}

function toValues(n: Network): FormValues {
  return {
    name: n.name,
    solanaRpc: n.solanaRpc,
    solanaChain: n.solanaChain,
    hlApi: n.hlApi,
    hlNetwork: n.hlNetwork ?? 'testnet',
    tomeApi: n.tomeApi,
  };
}

const fields: { name: keyof FormValues; label: string; testId?: string }[] = [
  { name: 'name', label: 'Name', testId: NetworkSelectors.NetworkName },
  { name: 'solanaRpc', label: 'Solana RPC', testId: 'network-solana-rpc' },
  { name: 'solanaChain', label: `Solana cluster (${SOLANA_CHAINS.join(', ')})` },
  { name: 'hlApi', label: 'Hyperliquid API', testId: 'network-hl-api' },
  {
    name: 'hlNetwork',
    label: 'Hyperliquid chain (testnet or mainnet)',
    testId: 'network-hl-network',
  },
  { name: 'tomeApi', label: 'tome API', testId: 'network-tome-api' },
];

export function NetworkForm({ isEditNetworkMode, title }: NetworkFormProps) {
  const location = useLocation();
  const navigate = useNavigate();
  const refresh = useRefreshWallet();
  const editing = (location.state as { network?: Network } | null)?.network;
  const base: Network =
    isEditNetworkMode && editing ? editing : { ...TESTNET, name: '', builtin: false };
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  async function onSubmit(v: FormValues) {
    setLoading(true);
    setError(null);
    try {
      if (!v.name.trim()) throw new Error('Enter a name');
      if (!['testnet', 'mainnet'].includes(v.hlNetwork.trim()))
        throw new Error('Hyperliquid chain must be testnet or mainnet');
      if (!(SOLANA_CHAINS as readonly string[]).includes(v.solanaChain))
        throw new Error(`Solana cluster must be one of ${SOLANA_CHAINS.join(', ')}`);
      const id =
        isEditNetworkMode && editing && !editing.builtin ? editing.id : `custom-${Date.now()}`;
      const network: Network = {
        id,
        name: v.name.trim(),
        solanaChain: v.solanaChain as Network['solanaChain'],
        solanaRpc: v.solanaRpc.trim(),
        hlApi: v.hlApi.trim().replace(/\/$/, ''),
        hlNetwork: v.hlNetwork.trim() === 'mainnet' ? 'mainnet' : 'testnet',
        tomeApi: v.tomeApi.trim().replace(/\/$/, ''),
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
                A network is a Solana RPC, a Hyperliquid API and the tome API. Review and trust the
                hosts before you add them.
                {isEditNetworkMode && editing?.builtin
                  ? ' Editing a preset saves it as a new custom network.'
                  : ''}
              </styled.span>
              <Title>Endpoints</Title>
              {fields.map(f => (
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
