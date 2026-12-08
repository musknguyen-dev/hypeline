import { useMemo } from "react";
import { BrowserRouter, Route, Routes } from "react-router-dom";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { ConnectionProvider, WalletProvider } from "@solana/wallet-adapter-react";
import { Toaster } from "sonner";
import { DEVNET } from "@hypeline/shared";
import { AccountProvider } from "./lib/account";
import { ThemeProvider, useTheme } from "./lib/theme";
import { Layout } from "./components/Layout";
import { HomePage } from "./pages/Home";
import { MarketPage } from "./pages/Market";
import { CreatePage } from "./pages/Create";
import { PortfolioPage } from "./pages/Portfolio";
import { LeaderboardPage } from "./pages/Leaderboard";
import { HowPage } from "./pages/How";
import { NotFound } from "./pages/NotFound";
import { ProfilePage } from "./pages/Profile";
import { SearchPage } from "./pages/Search";
import { CreatorPage } from "./pages/Creator";
import { TransparencyPage } from "./pages/Transparency";
import { OraclePage } from "./pages/Oracle";
import { RewardsPage } from "./pages/Rewards";
import { ActivityPage } from "./pages/Activity";
import { LegalPage } from "./pages/Legal";
import { CREATE_ENABLED } from "./lib/features";

const queryClient = new QueryClient({
  defaultOptions: { queries: { retry: 1, refetchOnWindowFocus: true, staleTime: 5_000 } },
});

function Toasts() {
  const { dark } = useTheme();
  return <Toaster theme={dark ? "dark" : "light"} position="bottom-right" richColors closeButton />;
}

export function App() {
  const wallets = useMemo(() => [], []); // Wallet-Standard wallets (Phantom, Solflare, Backpack…) are auto-detected
  return (
    <ThemeProvider>
      <QueryClientProvider client={queryClient}>
        <ConnectionProvider endpoint={import.meta.env.VITE_RPC_URL || DEVNET.rpc}>
          <WalletProvider wallets={wallets} autoConnect>
            <AccountProvider>
              <BrowserRouter>
                <Routes>
                  <Route element={<Layout />}>
                    <Route index element={<HomePage />} />
                    <Route path="market/:id/:slug?" element={<MarketPage />} />
                    {CREATE_ENABLED && <Route path="create" element={<CreatePage />} />}
                    <Route path="portfolio" element={<PortfolioPage />} />
                    <Route path="leaderboard" element={<LeaderboardPage />} />
                    <Route path="profile/:wallet" element={<ProfilePage />} />
                    <Route path="search" element={<SearchPage />} />
                    <Route path="creator/:channelId" element={<CreatorPage />} />
                    <Route path="how-it-works" element={<HowPage />} />
                    <Route path="transparency" element={<TransparencyPage />} />
                    <Route path="oracle" element={<OraclePage />} />
                    <Route path="rewards" element={<RewardsPage />} />
                    <Route path="activity" element={<ActivityPage />} />
                    <Route path="terms" element={<LegalPage doc="terms" />} />
                    <Route path="privacy" element={<LegalPage doc="privacy" />} />
                    <Route path="*" element={<NotFound />} />
                  </Route>
                </Routes>
              </BrowserRouter>
              <Toasts />
            </AccountProvider>
          </WalletProvider>
        </ConnectionProvider>
      </QueryClientProvider>
    </ThemeProvider>
  );
}
