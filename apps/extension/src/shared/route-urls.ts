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
  Hyperliquid = '/hyperliquid',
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

  // dApp approval popup (window.ethereum, Solana Wallet Standard, tome's own pages)
  Approve = '/approve/:id',
}
