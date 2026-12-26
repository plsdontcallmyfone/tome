"use client";
// Whether this page runs under Privy (a sign-in app is configured) or in local test mode. Components that call
// Privy hooks (Connect X in Settings) render only when it is true: outside PrivyProvider those hooks throw.
import { createContext, useContext } from "react";

export const PrivyOn = createContext(false);
export const usePrivyOn = () => useContext(PrivyOn);
