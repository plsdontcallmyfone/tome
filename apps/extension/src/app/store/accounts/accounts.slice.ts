// The wallet's account index model (was `chains.stx`): account i derives the ed25519 key at
// m/44'/501'/i'/0' (background keyring). The background reads `accounts.default` from
// persist:root to know how many derived accounts exist.
import { PayloadAction, createSlice } from '@reduxjs/toolkit';

import { defaultWalletKeyId } from '@shared/utils';

import { keySlice } from '../software-keys/software-key.slice';

interface AccountIndexState {
  highestAccountIndex: number;
  currentAccountIndex: number;
}

const initialState: Record<string, AccountIndexState> = {
  [defaultWalletKeyId]: { highestAccountIndex: 0, currentAccountIndex: 0 },
};

export const accountsSlice = createSlice({
  name: 'accounts',
  initialState,
  reducers: {
    initializeAccount(state) {
      state.default = { highestAccountIndex: 0, currentAccountIndex: 0 };
    },
    switchAccount(state, action: PayloadAction<number>) {
      state.default.currentAccountIndex = action.payload;
    },
    createNewAccount(state) {
      state.default.highestAccountIndex += 1;
      state.default.currentAccountIndex = state.default.highestAccountIndex;
    },
  },
  extraReducers: builder => {
    builder.addCase(keySlice.actions.signOut.toString(), state => {
      state.default = { highestAccountIndex: 0, currentAccountIndex: 0 };
    });
  },
});
