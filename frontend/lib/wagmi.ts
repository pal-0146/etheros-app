import { connectorsForWallets, type Wallet } from "@rainbow-me/rainbowkit";
import {
  braveWallet,
  coinbaseWallet,
  injectedWallet,
  metaMaskWallet,
  phantomWallet,
  rabbyWallet,
  rainbowWallet,
  walletConnectWallet,
} from "@rainbow-me/rainbowkit/wallets";
import { createConfig, createConnector, http } from "wagmi";
import { hardhat, sepolia } from "wagmi/chains";
import { injected } from "wagmi/connectors";

const projectId = (process.env.NEXT_PUBLIC_WALLETCONNECT_PROJECT_ID || "").trim();
const localRpc = process.env.NEXT_PUBLIC_LOCAL_RPC_URL || "http://127.0.0.1:8545";
const sepoliaRpc =
  process.env.NEXT_PUBLIC_SEPOLIA_RPC_URL || "https://ethereum-sepolia-rpc.publicnode.com";
const defaultChainPref = (process.env.NEXT_PUBLIC_DEFAULT_CHAIN || "").trim().toLowerCase();
const preferSepolia =
  defaultChainPref === "sepolia" ||
  (defaultChainPref !== "hardhat" && process.env.NODE_ENV === "production");

const METAMASK_ICON =
  "data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 28 28'%3E%3Crect width='28' height='28' rx='6' fill='%23fff'/%3E%3Cpath fill='%23ff5c16' d='m24 23.8-4.8-1.4-3.7 2.2h-2.5l-3.7-2.2-4.8 1.4L3 18.9l1.5-5.5L3 8.8 4.5 3 12 7.5h4.4L24 3l1.5 5.8-1.5 4.6 1.5 5.5z'/%3E%3C/svg%3E";

/**
 * Pure browser-extension MetaMask entry used when NEXT_PUBLIC_WALLETCONNECT_PROJECT_ID is empty,
 * avoiding WalletConnect relay initialization errors while still showing MetaMask + install links.
 */
function metaMaskBrowserWallet(): Wallet {
  const isInstalled =
    typeof window !== "undefined" &&
    Boolean(
      (window as unknown as { ethereum?: { isMetaMask?: boolean; isRabby?: boolean } }).ethereum
        ?.isMetaMask &&
        !(window as unknown as { ethereum?: { isRabby?: boolean } }).ethereum?.isRabby
    );

  return {
    id: "metaMaskExtension",
    name: "MetaMask",
    rdns: "io.metamask",
    iconUrl: METAMASK_ICON,
    iconBackground: "#ffffff",
    installed: isInstalled || undefined,
    downloadUrls: {
      chrome: "https://chromewebstore.google.com/detail/metamask/nkbihfbeogaeaoehlefnkodbefgpgknn",
      edge: "https://microsoftedge.microsoft.com/addons/detail/metamask/ejbalbakoplchlghecdalmeeeajnimhm",
      firefox: "https://addons.mozilla.org/firefox/addon/ether-metamask/",
      browserExtension: "https://metamask.io/download/",
    },
    createConnector: (walletDetails) =>
      createConnector((config) => ({
        ...injected({ target: "metaMask" })(config),
        ...walletDetails,
      })),
  };
}

const recommendedWallets = projectId
  ? [metaMaskWallet, rabbyWallet, coinbaseWallet, phantomWallet, rainbowWallet, walletConnectWallet]
  : [metaMaskBrowserWallet, rabbyWallet, coinbaseWallet, phantomWallet, braveWallet, injectedWallet];

const connectors = connectorsForWallets(
  [
    {
      groupName: "Compatible EVM Wallets",
      wallets: recommendedWallets,
    },
  ],
  {
    appName: "Etheros",
    projectId: projectId || "etheros-local-injected-only",
  }
);

export const SUPPORTED_CHAINS = preferSepolia
  ? ([sepolia, hardhat] as const)
  : ([hardhat, sepolia] as const);

export const wagmiConfig = createConfig({
  chains: SUPPORTED_CHAINS,
  connectors,
  multiInjectedProviderDiscovery: true,
  transports: {
    [hardhat.id]: http(localRpc),
    [sepolia.id]: http(sepoliaRpc),
  },
  ssr: true,
});
