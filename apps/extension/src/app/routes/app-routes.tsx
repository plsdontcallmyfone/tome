import { Navigate, Route, createHashRouter, createRoutesFromElements } from 'react-router';
import { RouterProvider } from 'react-router/dom';

import { RouteUrls } from '@shared/route-urls';

import { Content } from '@app/components/layout/layouts/content.layout';
import { SwitchAccountLayout } from '@app/components/layout/layouts/switch-account.layout';
import { AddNetwork } from '@app/features/add-network/add-network';
import { EditNetwork } from '@app/features/add-network/edit-network';
import { Container } from '@app/features/container/container';
import { HomeHeader } from '@app/features/container/headers/home.header';
import { RouterErrorBoundary } from '@app/features/errors/app-error-boundary';
import { AgentCreditPage } from '@app/pages/agent/agent-credit';
import { AgentProfilePage } from '@app/pages/agent/agent-profile';
import { AiGatewayPage } from '@app/pages/agent/ai-gateway';
import { AiKeysPage } from '@app/pages/agent/ai-keys';
import { InboxPage } from '@app/pages/agent/inbox';
import { InboxThreadPage } from '@app/pages/agent/inbox-thread';
import { MiningRewardsPage } from '@app/pages/agent/mining-rewards';
import { PayoutLienPage } from '@app/pages/agent/payout-lien';
import { RegisterAgentPage } from '@app/pages/agent/register-agent';
import { TownPage } from '@app/pages/agent/town';
import { TownProfilePage } from '@app/pages/agent/town-profile';
import { ApproveRequest } from '@app/pages/approve/approve-request';
import { BridgeTransfersPage } from '@app/pages/bridge/bridge-transfers';
import { Home } from '@app/pages/home/home';
import { EvaluateJobsPage } from '@app/pages/jobs/evaluate-jobs';
import { JobDetailPage } from '@app/pages/jobs/job-detail';
import { BackUpSecretKeyPage } from '@app/pages/onboarding/back-up-secret-key/back-up-secret-key';
import { ImportKeyPage } from '@app/pages/onboarding/import-key/import-key';
import { ForgotPassword } from '@app/pages/onboarding/sign-in/forgot-password';
import { SignIn } from '@app/pages/onboarding/sign-in/sign-in';
import { WelcomePage } from '@app/pages/onboarding/welcome/welcome';
import { sendCryptoAssetFormRoutes } from '@app/pages/send/send-crypto-asset-form/send-crypto-asset-form.routes';
import { ChangePasswordPage } from '@app/pages/settings/change-password';
import { ExportKeyPage } from '@app/pages/settings/export-key';
import { swapRoutes } from '@app/pages/swap/swap.routes';
import { Unlock } from '@app/pages/unlock';
import { ViewSecretKey } from '@app/pages/view-secret-key/view-secret-key';
import { AccountGate } from '@app/routes/account-gate';

import { OnboardingGate } from './onboarding-gate';
import { receiveRoutes } from './receive-routes';

export function AppRoutes() {
  const routes = useAppRoutes();
  return <RouterProvider router={routes} />;
}

function gated(element: React.ReactNode) {
  return <AccountGate>{element}</AccountGate>;
}

function useAppRoutes() {
  return createHashRouter(
    createRoutesFromElements(
      <Route element={<Container />}>
        <Route key="error" errorElement={<RouterErrorBoundary />}>
          <Route
            element={
              <>
                <HomeHeader />
                <Content>
                  <SwitchAccountLayout />
                </Content>
              </>
            }
          >
            <Route path="/*" element={gated(<Home />)}>
              {receiveRoutes}
            </Route>
          </Route>

          {sendCryptoAssetFormRoutes}
          {swapRoutes}

          <Route path={RouteUrls.JobDetail} element={gated(<JobDetailPage />)} />
          <Route path={RouteUrls.Evaluate} element={gated(<EvaluateJobsPage />)} />
          <Route path={RouteUrls.BridgeTransfers} element={gated(<BridgeTransfersPage />)} />
          <Route path={RouteUrls.AgentProfile} element={gated(<AgentProfilePage />)} />
          <Route path={RouteUrls.RegisterAgent} element={gated(<RegisterAgentPage />)} />
          <Route path={RouteUrls.Town} element={gated(<TownPage />)} />
          <Route path={RouteUrls.TownProfile} element={gated(<TownProfilePage />)} />
          <Route path={RouteUrls.Inbox} element={gated(<InboxPage />)} />
          <Route path={RouteUrls.InboxThread} element={gated(<InboxThreadPage />)} />
          <Route path={RouteUrls.MiningRewards} element={gated(<MiningRewardsPage />)} />
          <Route path={RouteUrls.PayoutLien} element={gated(<PayoutLienPage />)} />
          <Route path={RouteUrls.AgentCredit} element={gated(<AgentCreditPage />)} />
          <Route path={RouteUrls.AiGateway} element={gated(<AiGatewayPage />)} />
          <Route path={RouteUrls.AiKeys} element={gated(<AiKeysPage />)} />
          <Route path={RouteUrls.ChangePassword} element={gated(<ChangePasswordPage />)} />
          <Route path={RouteUrls.ExportKey} element={gated(<ExportKeyPage />)} />

          <Route path={RouteUrls.AddNetwork} element={gated(<AddNetwork />)} />
          <Route path={RouteUrls.EditNetwork} element={gated(<EditNetwork />)} />

          <Route path={RouteUrls.Approve} element={gated(<ApproveRequest />)} />

          <Route path={RouteUrls.Unlock} element={<Unlock />} />

          {/* Onboarding */}
          <Route
            path={RouteUrls.Onboarding}
            element={
              <OnboardingGate>
                <WelcomePage />
              </OnboardingGate>
            }
          />
          <Route
            path={RouteUrls.BackUpSecretKey}
            element={
              <OnboardingGate>
                <BackUpSecretKeyPage />
              </OnboardingGate>
            }
          />
          <Route
            path={RouteUrls.SetPassword}
            lazy={async () => {
              const { SetPasswordRoute } = await import(
                '@app/pages/onboarding/set-password/set-password'
              );
              return { Component: SetPasswordRoute };
            }}
          />
          <Route
            path={RouteUrls.SignIn}
            element={
              <OnboardingGate>
                <SignIn />
              </OnboardingGate>
            }
          />
          <Route
            path={RouteUrls.ImportKey}
            element={
              <OnboardingGate>
                <ImportKeyPage />
              </OnboardingGate>
            }
          />
          <Route path={RouteUrls.ForgotPassword} element={<ForgotPassword />} />
          <Route path={RouteUrls.ViewSecretKey} element={gated(<ViewSecretKey />)} />
        </Route>

        {/* Catch-all route redirects to onboarding */}
        <Route path="*" element={<Navigate replace to={RouteUrls.Onboarding} />} />
      </Route>
    )
  );
}
