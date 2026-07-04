import { useEffect } from "react";
import { Switch, Route } from "wouter";
import { Layout } from "./components/layout/Layout";
import { Toaster } from "sonner";
import { useWalletStore } from "./lib/walletStore";
import Dashboard from "./pages/Dashboard";
import Treasury from "./pages/Treasury";
import Credentials from "./pages/Credentials";
import Settlements from "./pages/Settlements";
import Bridge from "./pages/Bridge";
import Audit from "./pages/Audit";
import Settings from "./pages/Settings";
import ZKExplorer from "./pages/ZKExplorer";
import Support from "./pages/Support";
import ASP from "./pages/ASP";
import RWA from "./pages/RWA";

export default function App() {
  const connectDemo = useWalletStore((s) => s.connectDemo);

  // Auto-connect to demo account on first load so the wallet shows as "connected"
  // out of the box. Judges and reviewers see the full UI without needing any extension.
  useEffect(() => {
    connectDemo();
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  return (
    <>
      <Layout>
        <Switch>
          <Route path="/" component={Dashboard} />
          <Route path="/treasury" component={Treasury} />
          <Route path="/credentials" component={Credentials} />
          <Route path="/settlements" component={Settlements} />
          <Route path="/bridge" component={Bridge} />
          <Route path="/asp" component={ASP} />
          <Route path="/rwa" component={RWA} />
          <Route path="/audit" component={Audit} />
          <Route path="/explorer" component={ZKExplorer} />
          <Route path="/settings" component={Settings} />
          <Route path="/support" component={Support} />
          <Route component={Dashboard} />
        </Switch>
      </Layout>
      <Toaster
        richColors
        position="bottom-right"
        toastOptions={{
          style: {
            background: "var(--bg-elevated)",
            border: "1px solid var(--border-default)",
            color: "var(--text-primary)",
          },
        }}
      />
    </>
  );
}
