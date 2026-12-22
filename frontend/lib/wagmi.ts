import { connectorsForWallets } from "@rainbow-me/rainbowkit";
import {
  coinbaseWallet,
  injectedWallet,
  metaMaskWallet,
  rainbowWallet,
  walletConnectWallet,
} from "@rainbow-me/rainbowkit/wallets";
import { createConfig, http } from "wagmi";
import { hardhat, sepolia } from "wagmi/chains";

const projectId = (process.env.NEXT_PUBLIC_WALLETCONNECT_PROJECT_ID || "").trim();
const localRpc = process.env.NEXT_PUBLIC_LOCAL_RPC_URL || "http://127.0.0.1:8545";
const sepoliaRpc = process.env.NEXT_PUBLIC_SEPOLIA_RPC_URL || undefined;

const wallets = projectId
  ? [injectedWallet, metaMaskWallet, coinbaseWallet, walletConnectWallet, rainbowWallet]
  : [injectedWallet];

const connectors = connectorsForWallets(
  [
    {
      groupName: projectId ? "Popular Wallets" : "Browser Wallets",
      wallets,
    },
  ],
  {
    appName: "Etheros",
    projectId: projectId || "etheros-local-injected-only",
  }
);

export const wagmiConfig = createConfig({
  chains: [hardhat, sepolia],
  connectors,
  transports: {
    [hardhat.id]: http(localRpc),
    [sepolia.id]: http(sepoliaRpc),
  },
  ssr: true,
});
