import { useDispatch } from 'react-redux';

import { settingsSlice } from './settings.slice';

export const settingsActions = settingsSlice.actions;

export function useTogglePrivateMode() {
  const dispatch = useDispatch();
  return () => dispatch(settingsActions.togglePrivateMode());
}
