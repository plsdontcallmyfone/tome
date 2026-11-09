import { useState } from 'react';
import { useNavigate } from 'react-router';

import { Stack, styled } from 'cadre-styles/jsx';

import { Button, Callout } from '@cadre/ui';

import { RouteUrls } from '@shared/route-urls';

import { useKeyActions } from '@app/common/hooks/use-key-actions';
import { validatePassword } from '@app/common/validation/validate-password';
import { Field } from '@app/components/field';
import { Card, Content, Page } from '@app/components/layout';
import { PageHeader } from '@app/features/container/headers/page.header';
import { useToast } from '@app/features/toasts/use-toast';

/** Settings, Change password: re-encrypts the vault and the imported keys on this device. */
export function ChangePasswordPage() {
  const navigate = useNavigate();
  const toast = useToast();
  const { changePassword } = useKeyActions();
  const [current, setCurrent] = useState('');
  const [next, setNext] = useState('');
  const [repeat, setRepeat] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const strong = next ? validatePassword(next).meetsAllStrengthRequirements : false;
  const problem = !current
    ? 'Enter your current password'
    : !next
      ? 'Enter a new password'
      : !strong
        ? 'The new password is too weak'
        : next !== repeat
          ? 'The new passwords do not match'
          : next === current
            ? 'The new password is the same as the current one'
            : null;

  async function submit() {
    setBusy(true);
    setError(null);
    try {
      await changePassword(current, next);
      toast.success('Password changed');
      void navigate(RouteUrls.Home);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <PageHeader title="Change password" />
      <Content>
        <Page>
          <Card
            dataTestId="change-password"
            footer={
              <Button
                fullWidth
                aria-busy={busy}
                disabled={busy || !!problem}
                onClick={submit}
                data-testid="change-password-submit"
              >
                {problem && (current || next) ? problem : 'Change password'}
              </Button>
            }
          >
            <Stack gap="space.04">
              <styled.p textStyle="body.02" color="ink.text-subdued">
                Your password encrypts your Secret Key and imported keys on this device only. Your
                accounts and addresses do not change.
              </styled.p>
              <Field
                type="password"
                label="Current password"
                value={current}
                onChange={setCurrent}
                testId="change-password-current"
              />
              <Field
                type="password"
                label="New password"
                value={next}
                onChange={setNext}
                testId="change-password-new"
              />
              <Field
                type="password"
                label="Repeat new password"
                value={repeat}
                onChange={setRepeat}
                testId="change-password-repeat"
              />
              <styled.p textStyle="caption.01" color="ink.text-subdued">
                At least 12 characters and hard to guess, the same rule as when you set it.
              </styled.p>
              {error && (
                <Callout variant="error" data-testid="change-password-error">
                  {error}
                </Callout>
              )}
            </Stack>
          </Card>
        </Page>
      </Content>
    </>
  );
}
