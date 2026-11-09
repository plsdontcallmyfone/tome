import { useSelector } from 'react-redux';

import { createSelector } from '@reduxjs/toolkit';

import { defaultWalletKeyId } from '@shared/utils';

import { RootState } from '@app/store';

const selectKeysSlice = (state: RootState) => state['softwareKeys'];

export const selectDefaultSoftwareKey = createSelector(
  selectKeysSlice,
  state => state.entities[defaultWalletKeyId]
);

export function useCurrentKeyDetails() {
  return useSelector(selectDefaultSoftwareKey);
}
