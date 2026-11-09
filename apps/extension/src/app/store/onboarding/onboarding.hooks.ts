import { useAtom } from 'jotai';

import { seedInputErrorState } from './onboarding';

export function useSeedInputErrorState() {
  return useAtom(seedInputErrorState);
}
