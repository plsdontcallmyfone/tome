import { useParams } from 'react-router';

import { Callout } from '@cadre/ui';

import { useClipboard } from '@app/common/hooks/use-copy-to-clipboard';
import { useToast } from '@app/features/toasts/use-toast';
import { ASSETS, assetAddress, isAssetId } from '@app/query/cadre/assets';
import { useWalletState } from '@app/query/cadre/hooks';

import { ReceiveTokensLayout } from './components/receive-tokens.layout';

/** QR sheet for one asset (the wallet's ReceiveTokensLayout). */
export function ReceiveAssetSheet() {
  const { asset } = useParams();
  const toast = useToast();
  const st = useWalletState().data;
  const id = isAssetId(asset) ? asset : 'cadre';
  const a = ASSETS[id];
  // Cadre chain: checksummed Cx; Solana: the same key in base58
  const address = assetAddress(id, st?.selected?.address ?? '');
  const { onCopy } = useClipboard(address);
  const network = a.network;

  return (
    <ReceiveTokensLayout
      address={address}
      accountName={st?.selected?.name}
      title={a.symbol}
      warning={
        <Callout variant="info" mx="space.05" title={`Receive on ${network}`}>
          {a.id !== 'cadre'
            ? 'Native address. The same key is your Cx address on the agent chain.'
            : 'Agent-chain address (Cx). The same key is your address on Native.'}{' '}
          Send only {a.symbol} on {a.network} with this screen.
        </Callout>
      }
      onCopyAddressToClipboard={() => {
        onCopy();
        toast.success('Address copied');
      }}
    />
  );
}
