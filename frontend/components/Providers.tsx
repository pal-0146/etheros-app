"use client";

import React, { createContext, useContext, useEffect, useState } from "react";
import { darkTheme, lightTheme, RainbowKitProvider } from "@rainbow-me/rainbowkit";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { WagmiProvider } from "wagmi";
import { AuthProvider } from "@/lib/auth";
import { wagmiConfig } from "@/lib/wagmi";
import { WalletGuideProvider } from "@/components/WalletOnboarding";

type ThemeMode = "light" | "dark";

const ThemeContext = createContext<{ theme: ThemeMode; toggleTheme: () => void }>({
  theme: "dark",
  toggleTheme: () => {},
});

export function useThemeMode() {
  return useContext(ThemeContext);
}

export function Providers({ children }: { children: React.ReactNode }) {
  const [queryClient] = useState(() => new QueryClient());
  const [theme, setTheme] = useState<ThemeMode>("dark");

  useEffect(() => {
    const saved = window.localStorage.getItem("etheros.theme") as ThemeMode | null;
    const preferred =
      saved || (window.matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light");
    setTheme(preferred);
    document.documentElement.classList.toggle("dark", preferred === "dark");
  }, []);

  function toggleTheme() {
    const next: ThemeMode = theme === "dark" ? "light" : "dark";
    setTheme(next);
    window.localStorage.setItem("etheros.theme", next);
    document.documentElement.classList.toggle("dark", next === "dark");
  }

  return (
    <ThemeContext.Provider value={{ theme, toggleTheme }}>
      <WagmiProvider config={wagmiConfig}>
        <QueryClientProvider client={queryClient}>
          <RainbowKitProvider
            theme={
              theme === "dark"
                ? darkTheme({ accentColor: "#6366f1", borderRadius: "medium" })
                : lightTheme({ accentColor: "#4f46e5", borderRadius: "medium" })
            }
          >
            <AuthProvider>
              <WalletGuideProvider>{children}</WalletGuideProvider>
            </AuthProvider>
          </RainbowKitProvider>
        </QueryClientProvider>
      </WagmiProvider>
    </ThemeContext.Provider>
  );
}
