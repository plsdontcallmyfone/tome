import { useCallback, useState } from 'react';
import { useNavigate } from 'react-router';

import { OnboardingSelectors } from '@tests/selectors/onboarding.selectors';
import { Form, Formik } from 'formik';
import { debounce } from 'ts-debounce';
import * as yup from 'yup';

import { Button } from '@cadre/ui';
import { isUndefined } from '@cadre/utils';

import { RouteUrls } from '@shared/route-urls';

import { useKeyActions } from '@app/common/hooks/use-key-actions';
import {
  blankPasswordValidation,
  validatePassword,
} from '@app/common/validation/validate-password';
import { Content, TwoColumnLayout } from '@app/components/layout';
import { OnboardingHeader } from '@app/features/container/headers/onboarding.header';
import { OnboardingGate } from '@app/routes/onboarding-gate';

import { PasswordField } from './components/password-field';

// Imported dynamically
// ts-unused-exports:disable-next-line
export function SetPasswordRoute() {
  return (
    <OnboardingGate>
      <SetPasswordPage />
    </OnboardingGate>
  );
}

interface SetPasswordFormValues {
  password: string;
  confirmPassword: string;
}
const setPasswordFormValues: SetPasswordFormValues = { password: '', confirmPassword: '' };

function SetPasswordPage() {
  const [loading, setLoading] = useState(false);
  const [strengthResult, setStrengthResult] = useState(blankPasswordValidation);
  const { setPassword } = useKeyActions();
  const navigate = useNavigate();

  const submit = useCallback(
    async (password: string) => {
      await setPassword(password);
      void navigate(RouteUrls.Home, { replace: true, state: { fromOnboarding: true } });
    },
    [setPassword, navigate]
  );

  const onSubmit = useCallback(
    async ({ password }: SetPasswordFormValues) => {
      if (!password) return;
      setLoading(true);
      if (strengthResult.meetsAllStrengthRequirements) {
        await submit(password);
        return;
      }
      setLoading(false);
    },
    [strengthResult, submit]
  );

  const validationSchema = yup.object({
    password: yup
      .string()
      .required()
      .test({
        message: 'Weak',
        test: debounce((value: unknown) => {
          if (isUndefined(value)) {
            setStrengthResult(blankPasswordValidation);
            return false;
          }
          if (typeof value !== 'string') return false;
          const result = validatePassword(value);
          setStrengthResult(result);
          return result.meetsAllStrengthRequirements;
        }, 60) as unknown as yup.TestFunction<any, any>,
      }),
  });
  return (
    <>
      <OnboardingHeader />
      <Content>
        <Formik
          initialValues={setPasswordFormValues}
          onSubmit={onSubmit}
          validationSchema={validationSchema}
          validateOnBlur
          validateOnMount
          validateOnChange
        >
          {({ dirty, isSubmitting, isValid }) => (
            <Form>
              <TwoColumnLayout
                wideChild={false}
                title={
                  <>
                    Set a <br />
                    password
                  </>
                }
                content={
                  <>
                    Your password protects your Secret Key on this device only. To access your
                    wallet on another device, you'll need just your Secret Key.
                  </>
                }
              >
                <>
                  <PasswordField strengthResult={strengthResult} isDisabled={loading} />
                  <Button
                    data-testid={OnboardingSelectors.SetPasswordBtn}
                    disabled={loading || !(dirty && isValid)}
                    aria-busy={loading || isSubmitting}
                    mt="space.08"
                    type="submit"
                  >
                    Continue
                  </Button>
                </>
              </TwoColumnLayout>
            </Form>
          )}
        </Formik>
      </Content>
    </>
  );
}
