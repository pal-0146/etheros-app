import type { Metadata } from "next";
import "./globals.css";
import { Header } from "@/components/Header";
import { Providers } from "@/components/Providers";

export const metadata: Metadata = {
  title: "Etheros — Decentralized Ethereum + IPFS Data Vault",
  description:
    "Anchor, encrypt, share, and monetize verifiable IPFS data assets with Ethereum smart-contract access control.",
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en" suppressHydrationWarning>
      <body>
        <Providers>
          <div className="flex min-h-screen flex-col">
            <Header />
            <main className="mx-auto w-full max-w-6xl flex-1 px-4 py-8">{children}</main>
            <footer className="border-t border-slate-200/80 py-6 text-center text-xs text-slate-500 dark:border-slate-800/80 dark:text-slate-400">
              Etheros v1.0.0 — Ethereum + IPFS Distributed Data Vault (MIT License)
            </footer>
          </div>
        </Providers>
      </body>
    </html>
  );
}
