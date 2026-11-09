import { useSelector } from 'react-redux';

import { createSelector } from '@reduxjs/toolkit';

import { defaultWalletKeyId } from '@shared/utils';
import { decodeText } from '@shared/utils/text-encoding';

import { RootState } from '..';

const selectInMemoryKeys = (state: RootState) => state.inMemoryKeys;

const selectDefaultInMemoryWalletKeyBytes = createSelector(
  selectInMemoryKeys,
  state => state.keys[defaultWalletKeyId]
);

const selectHasDefaultInMemoryWalletKey = createSelector(
  selectDefaultInMemoryWalletKeyBytes,
  key => !!key
);

export function useHasDefaultInMemoryWalletSecretKey() {
  return useSelector(selectHasDefaultInMemoryWalletKey);
}

// Not memoized, so the decoded phrase is not kept as cleartext in a selector cache
export const selectDefaultWalletKey = (state: RootState) => {
  const bytes = selectDefaultInMemoryWalletKeyBytes(state);
  return bytes ? decodeText(bytes) : null;
};

export function useDefaultWalletSecretKey() {
  return useSelector(selectDefaultWalletKey);
}
