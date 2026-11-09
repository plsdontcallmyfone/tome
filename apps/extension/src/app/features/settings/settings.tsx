import { useMemo, useState } from 'react';
import { useLocation, useNavigate } from 'react-router';

import { SettingsSelectors } from '@tests/selectors/settings.selectors';
import { css } from 'cadre-styles/css';
import { Flex, Stack, styled } from 'cadre-styles/jsx';

import {
  ArrowsRepeatLeftRightIcon,
  Caption,
  DropdownMenu,
  ExitIcon,
  ExpandIcon,
  Eye1ClosedIcon,
  Eye1Icon,
  Flag,
  GlobeTiltedIcon,
  KeyIcon,
  LockIcon,
  PuzzleIcon,
  SunInCloudIcon,
} from '@cadre/ui';

import { autoLockLabel, nextAutoLock } from '@shared/cadre/autolock';
import { RouteUrls } from '@shared/route-urls';

import { useHasKeys } from '@app/common/hooks/auth/use-has-keys';
import { useKeyActions } from '@app/common/hooks/use-key-actions';
import { truncateString } from '@app/common/utils';
import { openIndexPageInNewTab } from '@app/common/utils/open-in-new-tab';
import { AppVersion } from '@app/components/app-version';
import { Divider } from '@app/components/layout/divider';
import { ConnectedAppsSheet } from '@app/features/settings/connected-apps/connected-apps';
import { NetworkSheet } from '@app/features/settings/network/network';
import { SignOut } from '@app/features/settings/sign-out/sign-out-confirm';
import { ThemeSheet } from '@app/features/settings/theme/theme-dialog';
import { call } from '@app/query/cadre/api';
import { useRefreshCadre, useWalletState } from '@app/query/cadre/hooks';
import { useTogglePrivateMode } from '@app/store/settings/settings.actions';
import { useIsPrivateMode } from '@app/store/settings/settings.selectors';

interface SettingsProps {
  canLockWallet?: boolean;
  triggerButton: React.ReactNode;
  toggleSwitchAccount?(): void;
}
export function Settings({
  canLockWallet = true,
  triggerButton,
  toggleSwitchAccount,
}: SettingsProps) {
  const [showSignOut, setShowSignOut] = useState(false);
  const [showChangeTheme, setShowChangeTheme] = useState(false);
  const [showChangeNetwork, setShowChangeNetwork] = useState(false);
  const [showConnectedApps, setShowConnectedApps] = useState(false);

  const { hasKeys } = useHasKeys();

  const { lockWallet } = useKeyActions();

  const walletState = useWalletState().data;
  const currentNetworkName = walletState?.network.name ?? '';
  const autoLock = walletState?.settings.autoLockMinutes;
  const refresh = useRefreshCadre();
  const navigate = useNavigate();

  const isPrivateMode = useIsPrivateMode();
  const togglePrivateMode = useTogglePrivateMode();

  const location = useLocation();

  const bottomGroupItems = useMemo(
    () =>
      [
        canLockWallet && hasKeys && (
          <DropdownMenu.Item
            onSelect={() => {
              void lockWallet();
              void navigate(RouteUrls.Unlock, {
                replace: true,
                state: { from: `${location.pathname}${location.search}` },
              });
            }}
            data-testid={SettingsSelectors.LockListItem}
          >
            <Flag img={<LockIcon />} textStyle="label.02" width="100%">
              Lock
            </Flag>
          </DropdownMenu.Item>
        ),

        hasKeys && (
          <DropdownMenu.Item
            onSelect={() => setShowSignOut(!showSignOut)}
            data-testid={SettingsSelectors.SignOutListItem}
          >
            <Flag
              color="red.action-primary-default"
              img={<ExitIcon />}
              textStyle="label.02"
              width="100%"
            >
              Sign out
            </Flag>
          </DropdownMenu.Item>
        ),
      ].filter(Boolean),
    [canLockWallet, hasKeys, lockWallet, navigate, showSignOut, location.pathname, location.search]
  );

  return (
    <>
      <DropdownMenu.Root>
        <DropdownMenu.IconButton>{triggerButton}</DropdownMenu.IconButton>
        <DropdownMenu.Portal>
          <DropdownMenu.Content
            align="end"
            side="bottom"
            sideOffset={8}
            className={css({
              width: 'settingsMenuWidth',
              maxHeight: 'var(--radix-dropdown-menu-content-available-height)',
              overflowY: 'scroll',
            })}
          >
            <DropdownMenu.Group>
              {hasKeys && toggleSwitchAccount && (
                <DropdownMenu.Item
                  data-testid={SettingsSelectors.SigningAccountCard}
                  onSelect={toggleSwitchAccount}
                >
                  <Flag img={<ArrowsRepeatLeftRightIcon />} textStyle="label.02" width="100%">
                    Switch account
                  </Flag>
                </DropdownMenu.Item>
              )}
              {hasKeys && (
                <DropdownMenu.Item
                  data-testid={SettingsSelectors.ViewSecretKeyListItem}
                  onSelect={() => navigate(RouteUrls.ViewSecretKey)}
                >
                  <Flag img={<KeyIcon />} textStyle="label.02" width="100%">
                    View Secret Key
                  </Flag>
                </DropdownMenu.Item>
              )}
              {hasKeys && (
                <DropdownMenu.Item
                  data-testid="settings-export-key"
                  onSelect={() => navigate(RouteUrls.ExportKey)}
                >
                  <Flag img={<KeyIcon />} textStyle="label.02" width="100%">
                    Export private key
                  </Flag>
                </DropdownMenu.Item>
              )}
              {hasKeys && (
                <DropdownMenu.Item
                  data-testid="settings-change-password"
                  onSelect={() => navigate(RouteUrls.ChangePassword)}
                >
                  <Flag img={<LockIcon />} textStyle="label.02" width="100%">
                    Change password
                  </Flag>
                </DropdownMenu.Item>
              )}
              <styled.div hideFrom="md">
                <DropdownMenu.Item
                  data-testid={SettingsSelectors.OpenWalletInNewTab}
                  onSelect={() => openIndexPageInNewTab(location.pathname)}
                >
                  <Flag img={<ExpandIcon />} textStyle="label.02" width="100%">
                    Maximize
                  </Flag>
                </DropdownMenu.Item>
              </styled.div>

              <DropdownMenu.Item
                data-testid={SettingsSelectors.ChangeNetworkAction}
                onSelect={() => setShowChangeNetwork(!showChangeNetwork)}
              >
                <Flag img={<GlobeTiltedIcon />} width="100%">
                  <Stack gap="space.00">
                    <styled.span textStyle="label.02">Change network</styled.span>
                    <Caption data-testid={SettingsSelectors.CurrentNetwork}>
                      {truncateString(currentNetworkName, 15)}
                    </Caption>
                  </Stack>
                </Flag>
              </DropdownMenu.Item>

              {hasKeys && autoLock !== undefined && (
                <DropdownMenu.Item
                  data-testid="settings-auto-lock"
                  onSelect={e => {
                    e.preventDefault();
                    void call('saveSettings', {
                      settings: { autoLockMinutes: nextAutoLock(autoLock), autoLockV: 1 },
                    }).then(() => refresh());
                  }}
                >
                  <Flag img={<LockIcon />} width="100%">
                    <Stack gap="space.00">
                      <styled.span textStyle="label.02">Auto-lock</styled.span>
                      <Caption data-testid="settings-auto-lock-value">
                        {autoLockLabel(autoLock)}
                      </Caption>
                    </Stack>
                  </Flag>
                </DropdownMenu.Item>
              )}

              <DropdownMenu.Item
                data-testid="settings-connected-apps"
                onSelect={() => setShowConnectedApps(!showConnectedApps)}
              >
                <Flag img={<PuzzleIcon />} textStyle="label.02" width="100%">
                  Connected apps
                </Flag>
              </DropdownMenu.Item>

              <DropdownMenu.Item
                data-testid={SettingsSelectors.ToggleTheme}
                onSelect={() => setShowChangeTheme(!showChangeTheme)}
              >
                <Flag img={<SunInCloudIcon />} width="100%">
                  <Flex justifyContent="space-between" textStyle="label.02">
                    Change theme
                  </Flex>
                </Flag>
              </DropdownMenu.Item>

              <DropdownMenu.Item
                data-testid={SettingsSelectors.TogglePrivacy}
                onSelect={() => togglePrivateMode()}
              >
                <Flag img={isPrivateMode ? <Eye1ClosedIcon /> : <Eye1Icon />} width="100%">
                  <Flex justifyContent="space-between" textStyle="label.02">
                    Toggle privacy
                  </Flex>
                </Flag>
              </DropdownMenu.Item>
            </DropdownMenu.Group>
            {bottomGroupItems.length > 0 && (
              <>
                <Divider />
                <DropdownMenu.Group>{...bottomGroupItems}</DropdownMenu.Group>
              </>
            )}

            <AppVersion />
          </DropdownMenu.Content>
        </DropdownMenu.Portal>
      </DropdownMenu.Root>
      {showSignOut && <SignOut onClose={() => setShowSignOut(!showSignOut)} />}
      {showChangeTheme && <ThemeSheet onClose={() => setShowChangeTheme(!showChangeTheme)} />}
      {showChangeNetwork && (
        <NetworkSheet onClose={() => setShowChangeNetwork(!showChangeNetwork)} />
      )}
      {showConnectedApps && <ConnectedAppsSheet onClose={() => setShowConnectedApps(false)} />}
    </>
  );
}
