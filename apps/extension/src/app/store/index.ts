import { useDispatch, useSelector } from 'react-redux';

import {
  Action,
  AnyAction,
  ThunkAction,
  Tuple,
  combineReducers,
  configureStore,
} from '@reduxjs/toolkit';
import {
  FLUSH,
  PAUSE,
  PERSIST,
  PURGE,
  REGISTER,
  REHYDRATE,
  persistReducer,
  persistStore,
} from 'redux-persist';
import { PersistPartial } from 'redux-persist/es/persistReducer';

import { persistConfig } from '@shared/storage/redux-pesist';

import { accountsSlice } from './accounts/accounts.slice';
import { inMemoryKeySlice } from './in-memory-key/in-memory-key.slice';
import { settingsSlice } from './settings/settings.slice';
import { keySlice } from './software-keys/software-key.slice';
import { broadcastActionTypeToOtherFramesMiddleware } from './utils/broadcast-action-types';

export interface RootState {
  accounts: ReturnType<typeof accountsSlice.reducer>;
  inMemoryKeys: ReturnType<typeof inMemoryKeySlice.reducer>;
  softwareKeys: ReturnType<typeof keySlice.reducer>;
  settings: ReturnType<typeof settingsSlice.reducer>;
}

const appReducer = combineReducers({
  accounts: accountsSlice.reducer,
  inMemoryKeys: inMemoryKeySlice.reducer,
  softwareKeys: keySlice.reducer,
  settings: settingsSlice.reducer,
});

function rootReducer(state: RootState | undefined, action: Action) {
  if (action.type === keySlice.actions.signOut.type) return appReducer(undefined, action);
  return appReducer(state, action);
}

const persistedReducer = persistReducer(persistConfig, rootReducer);

export const store = configureStore({
  reducer: persistedReducer,
  middleware: getDefaultMiddleware =>
    getDefaultMiddleware({
      serializableCheck: {
        ignoredActions: [FLUSH, REHYDRATE, PAUSE, PERSIST, PURGE, REGISTER],
      },
    }).concat(new Tuple(broadcastActionTypeToOtherFramesMiddleware)),
});

export const persistor = persistStore(store);

export type AppThunk<ReturnType = void> = ThunkAction<ReturnType, RootState, unknown, AnyAction>;

type AppDispatch = typeof store.dispatch & ((action: AppThunk) => void);

export const useAppDispatch: () => AppDispatch = useDispatch;

const selectHasRehydrated = (state: RootState & PersistPartial) => state._persist.rehydrated;

export function useHasStateRehydrated() {
  return useSelector(selectHasRehydrated);
}
