import { PayloadAction, createEntityAdapter, createSlice } from '@reduxjs/toolkit';

import { defaultWalletKeyId } from '@shared/utils';

interface KeyConfig {
  type: 'software';
  id: 'default';
  encryptedSecretKey: string;
  salt: string;
}
const keyAdapter = createEntityAdapter<KeyConfig>();

const initialKeysState = keyAdapter.getInitialState();

export const keySlice = createSlice({
  name: 'softwareKeys',
  initialState: initialKeysState,
  reducers: {
    createSoftwareWalletComplete(state, action: PayloadAction<KeyConfig>) {
      keyAdapter.upsertOne(state as any, action.payload);
    },
    signOut(state) {
      keyAdapter.removeOne(state as any, defaultWalletKeyId);
    },
  },
});
