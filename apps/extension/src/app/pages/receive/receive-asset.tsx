import { useParams } from 'react-router';

import { Callout } from '@kit/ui';

import { useClipboard } from '@app/common/hooks/use-copy-to-clipboard';
import { useToast } from '@app/features/toasts/use-toast';
import { ASSETS, assetAddress, isAssetId } from '@app/query/tome/assets';
import { useWalletState } from '@app/query/tome/hooks';

import { ReceiveTokensLayout } from './components/receive-tokens.layout';

/** QR sheet for one asset (the wallet's ReceiveTokensLayout). */
export function ReceiveAssetSheet() {
  const { asset } = useParams();
  const toast = useToast();
  const st = useWalletState().data;
  const id = isAssetId(asset) ? asset : 'sol';
  const a = ASSETS[id];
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
          Your Solana address. Send only {a.symbol} and Solana tokens on {a.network} to it.
        </Callout>
      }
      onCopyAddressToClipboard={() => {
        onCopy();
        toast.success('Address copied');
      }}
    />
  );
}
