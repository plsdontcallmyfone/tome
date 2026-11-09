import { useLoadingState } from '@app/store/ui/ui.hooks';

export function useLoading(key: string) {
  const [state, setState] = useLoadingState(key);

  const setIsLoading = () => setState('loading');
  const setIsIdle = () => setState('idle');

  const isLoading = state === 'loading';
  return {
    isLoading,
    setIsLoading,
    setIsIdle,
  };
}
