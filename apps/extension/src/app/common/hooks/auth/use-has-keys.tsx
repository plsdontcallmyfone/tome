import { useCurrentKeyDetails } from '@app/store/software-keys/software-key.selectors';

export function useHasKeys() {
  const hasSoftwareKeys = !!useCurrentKeyDetails();
  return { hasSoftwareKeys, hasKeys: hasSoftwareKeys };
}
