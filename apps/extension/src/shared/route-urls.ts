export enum RouteUrls {
  // Onboarding routes
  Onboarding = '/get-started',
  BackUpSecretKey = '/back-up-secret-key',
  SetPassword = '/set-password',
  SignIn = '/sign-in',
  ForgotPassword = '/forgot-password',
  ImportKey = '/import-key',

  // Active wallet routes
  Home = '/',
  AddNetwork = '/add-network',
  EditNetwork = '/edit-network',
  ViewSecretKey = '/view-secret-key',
  ChangePassword = '/change-password',
  ExportKey = '/export-key',

  // Home tabs (nested routes of Home)
  Activity = '/activity',
  Jobs = '/jobs',
  Agent = '/agent',
  // Home modal routes (relative)
  Receive = 'receive',
  ReceiveAsset = 'receive/:asset',

  // Locked wallet route
  Unlock = '/unlock',

  // Send
  SendCryptoAsset = '/send',
  SendCryptoAssetForm = '/send/:symbol',
  SendCryptoAssetFormRecipientAccounts = 'recipient-accounts',
  SendCryptoAssetReview = '/send/:symbol/review',
  SentTxSummary = '/sent/:symbol/:txid',

  // Swap = bridge (Solana <-> agent chain) and buying CADRE with SOL (pump.fun / PumpSwap)
  Swap = '/swap/:base/:quote?',
  SwapAssetSelectBase = 'select-base',
  SwapAssetSelectQuote = 'select-quote',
  SwapReview = '/swap/:base/:quote/review',

  // Agent chain features with no standard screen, in the wallet's page pattern
  JobDetail = '/jobs/job/:jobId',
  Evaluate = '/jobs/evaluate',
  BridgeTransfers = '/bridge',
  AgentProfile = '/agent/profile',
  RegisterAgent = '/agent/register',
  Town = '/agent/town',
  TownProfile = '/agent/town/profile',
  Inbox = '/agent/inbox',
  InboxThread = '/agent/inbox/thread',
  MiningRewards = '/agent/rewards',
  PayoutLien = '/agent/lien',
  AgentCredit = '/agent/credit',
  AiGateway = '/agent/ai',
  AiKeys = '/agent/ai/keys',

  // dApp approval popup (window.cadre, Solana Wallet Standard)
  Approve = '/cadre/approve/:id',
}

/** Swap screen path for a pair (bridge both ways, or SOL to CADRE on Solana). */
export function swapPath(
  base: 'cadre' | 'spl' | 'sol',
  quote?: 'cadre' | 'spl' | 'sol',
  review = false
) {
  return `/swap/${base}${quote ? `/${quote}` : ''}${review ? '/review' : ''}`;
}
