"use client";

import React, { createContext, useCallback, useContext, useEffect, useMemo, useState } from "react";
import { useAccount, useChainId, useSignMessage } from "wagmi";
import { api } from "@/lib/api";
import { buildSiweMessage } from "@/lib/contract";

interface StoredSession {
  token: string;
  address: string;
  expiresAt: string;
}

interface AuthContextValue {
  token: string | null;
  siweAddress: string | null;
  isAuthenticated: boolean;
  isSigningIn: boolean;
  authError: string | null;
  signIn: () => Promise<string>;
  signOut: () => void;
}

const STORAGE_KEY = "etheros.siwe.v1";

const AuthContext = createContext<AuthContextValue | null>(null);

export function AuthProvider({ children }: { children: React.ReactNode }) {
  const { address, isConnected, chainId: walletChainId } = useAccount();
  const fallbackChainId = useChainId();
  const chainId = isConnected && walletChainId ? walletChainId : fallbackChainId;
  const { signMessageAsync } = useSignMessage();

  const [session, setSession] = useState<StoredSession | null>(null);
  const [isSigningIn, setIsSigningIn] = useState(false);
  const [authError, setAuthError] = useState<string | null>(null);

  useEffect(() => {
    try {
      const raw = window.localStorage.getItem(STORAGE_KEY);
      if (!raw) return;
      const parsed = JSON.parse(raw) as StoredSession;
      if (new Date(parsed.expiresAt).getTime() > Date.now()) {
        setSession(parsed);
      } else {
        window.localStorage.removeItem(STORAGE_KEY);
      }
    } catch {
      window.localStorage.removeItem(STORAGE_KEY);
    }
  }, []);

  // Clear stored session if wallet disconnects or switches to a different address
  useEffect(() => {
    if (!session) return;
    if (!isConnected || (address && session.address.toLowerCase() !== address.toLowerCase())) {
      setSession(null);
      window.localStorage.removeItem(STORAGE_KEY);
    }
  }, [address, isConnected, session]);

  const signOut = useCallback(() => {
    setSession(null);
    setAuthError(null);
    window.localStorage.removeItem(STORAGE_KEY);
  }, []);

  const signIn = useCallback(async (): Promise<string> => {
    if (!address) {
      throw new Error("Connect your Ethereum wallet first.");
    }
    setIsSigningIn(true);
    setAuthError(null);
    try {
      const { nonce } = await api.nonce();
      const message = buildSiweMessage({
        domain: window.location.host,
        address,
        uri: window.location.origin,
        chainId,
        nonce,
      });
      const signature = await signMessageAsync({ message });
      const verified = await api.verifySiwe(message, signature);
      const next: StoredSession = {
        token: verified.accessToken,
        address: verified.address,
        expiresAt: verified.expiresAt,
      };
      setSession(next);
      window.localStorage.setItem(STORAGE_KEY, JSON.stringify(next));
      return next.token;
    } catch (err) {
      const msg = err instanceof Error ? err.message : "SIWE sign-in failed";
      setAuthError(msg);
      throw err;
    } finally {
      setIsSigningIn(false);
    }
  }, [address, chainId, signMessageAsync]);

  const isAuthenticated = Boolean(
    session && address && session.address.toLowerCase() === address.toLowerCase()
  );

  const value = useMemo<AuthContextValue>(
    () => ({
      token: isAuthenticated && session ? session.token : null,
      siweAddress: isAuthenticated && session ? session.address : null,
      isAuthenticated,
      isSigningIn,
      authError,
      signIn,
      signOut,
    }),
    [authError, isAuthenticated, isSigningIn, session, signIn, signOut]
  );

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth(): AuthContextValue {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error("useAuth must be used inside AuthProvider");
  return ctx;
}
