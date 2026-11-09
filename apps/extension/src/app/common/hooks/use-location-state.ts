import { useLocation } from 'react-router';

import get from 'lodash.get';

type LocationState = string | boolean | undefined | number | Location;

export function useLocationState<T extends LocationState>(propName: string): T;
export function useLocationState<T extends LocationState>(
  propName: string,
  defaultValue: string
): T;
export function useLocationState(propName: string): string | undefined;
export function useLocationState(propName: string, defaultValue: string): string;
export function useLocationState(propName: string, defaultValue?: string) {
  const location = useLocation();
  return get(location, `state.${propName}`, defaultValue);
}
