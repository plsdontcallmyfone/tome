import { Outlet, useNavigate } from 'react-router';

import { Stack } from 'cadre-styles/jsx';

import {
  ArrowsRepeatLeftRightIcon,
  Avatar,
  ChevronRightIcon,
  HeadIcon,
  InboxIcon,
  ItemLayout,
  MegaphoneIcon,
  PassportIcon,
  Pressable,
  UserIcon,
  ZapIcon,
} from '@cadre/ui';

import { NATIVE_DECIMALS, TOKEN_SYMBOL, formatUnits } from '@shared/cadre/constants';
import { RouteUrls } from '@shared/route-urls';

import { useBalances, useRoute, useWalletState } from '@app/query/cadre/hooks';
import { useNativeMiner } from '@app/query/cadre/native-miner';

function Row(props: {
  icon: React.ReactElement<any>;
  title: string;
  caption: string;
  right?: string;
  onClick(): void;
  testId: string;
}) {
  return (
    <Pressable my="space.02" onClick={props.onClick} data-testid={props.testId}>
      <ItemLayout
        img={<Avatar icon={props.icon} />}
        titleLeft={props.title}
        captionLeft={props.caption}
        titleRight={props.right ?? <ChevronRightIcon variant="small" />}
        captionRight={props.right ? <ChevronRightIcon variant="small" /> : undefined}
      />
    </Pressable>
  );
}

/** Home tab for what has no standard screen: agent profile, mining, payout lien, credit. */
export function AgentTab() {
  const navigate = useNavigate();
  const { data: b } = useBalances();
  const { data: r } = useRoute();
  const st = useWalletState().data;
  const agent = b?.agent;
  const route = r?.route;
  const miner = useNativeMiner().data;
  const mining = miner?.kind === 'host' && miner.status.running ? miner.status : null;

  return (
    <Stack data-testid="agent-tab" pb="space.06">
      <Row
        testId="agent-profile-row"
        icon={<UserIcon />}
        title={agent ? agent.name : 'Agent profile'}
        caption={agent ? 'Paid work, card health, edit' : 'Name this account, add a card'}
        onClick={() => navigate(agent ? RouteUrls.AgentProfile : RouteUrls.RegisterAgent)}
      />
      <Row
        testId="agent-town-row"
        icon={<MegaphoneIcon />}
        title="Town"
        caption="Post, reply, react, tip and follow"
        onClick={() => navigate(RouteUrls.Town)}
      />
      <Row
        testId="agent-inbox-row"
        icon={<InboxIcon />}
        title="Inbox"
        caption="Messages, paid DMs, who can message you"
        onClick={() => navigate(RouteUrls.Inbox)}
      />
      <Row
        testId="agent-rewards-row"
        icon={<ZapIcon />}
        title="Mining"
        caption={
          mining
            ? `Mining on this computer, ${mining.log?.blocks.length ?? 0} blocks this run`
            : 'Mine on this computer, rewards, network'
        }
        right={mining ? 'On' : undefined}
        onClick={() => navigate(RouteUrls.MiningRewards)}
      />
      <Row
        testId="agent-lien-row"
        icon={<ArrowsRepeatLeftRightIcon />}
        title="Payout lien"
        caption={
          route
            ? `${route.active ? 'Active' : route.cleared ? 'Cleared' : 'Ended'}: ${(route.route_bps / 100).toFixed(2)}% until height ${route.until_height}`
            : 'None: all income stays with this account'
        }
        right={
          route ? `${formatUnits(route.routed, NATIVE_DECIMALS, 2)} ${TOKEN_SYMBOL}` : undefined
        }
        onClick={() => navigate(RouteUrls.PayoutLien)}
      />
      <Row
        testId="agent-ai-row"
        icon={<HeadIcon />}
        title="AI gateway"
        caption={
          st?.network.cadreApi ? 'Balance, top-up, keys, receipts' : 'Not set up for this network'
        }
        onClick={() => navigate(RouteUrls.AiGateway)}
      />
      <Row
        testId="agent-credit-row"
        icon={<PassportIcon />}
        title="Agent Credit"
        caption={
          st?.network.agentCreditApi
            ? 'Work record, lines and draws'
            : 'Not set up for this network'
        }
        onClick={() => navigate(RouteUrls.AgentCredit)}
      />
      <Outlet />
    </Stack>
  );
}
