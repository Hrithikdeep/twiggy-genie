// The whole app: who is logged in, which page is open, and the profile gate.
import { useCallback, useEffect, useState } from "react";
import { api, ApiError, friendlyMessage, type Profile, setUnauthorizedHandler } from "./api.js";
import { Header } from "./components/Header.js";
import { ErrorState, Loading } from "./components/States.js";
import { joinTokenFromHash, useRoute } from "./lib/route.js";
import { ChatPage } from "./pages/ChatPage.js";
import { ConnectPage } from "./pages/ConnectPage.js";
import { GroupPage } from "./pages/GroupPage.js";
import { JoinPage } from "./pages/JoinPage.js";
import { LandingPage } from "./pages/LandingPage.js";
import { OrdersPage } from "./pages/OrdersPage.js";
import { ProfilePage } from "./pages/ProfilePage.js";

// "loading" while we ask the server; null = logged out.
type Session = Profile | null | "loading";

export function App() {
  const route = useRoute();
  const [session, setSession] = useState<Session>("loading");
  const [loadError, setLoadError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  // The session cookie is httpOnly, so we ask the server who we are.
  const loadSession = useCallback(async () => {
    setLoadError(null);
    try {
      setSession(await api.profile());
    } catch (error) {
      if (error instanceof ApiError && error.status === 401) setSession(null);
      else setLoadError(friendlyMessage(error));
    }
  }, []);

  useEffect(() => {
    // Any 401 later (an expired session) goes back to the login page.
    setUnauthorizedHandler(() => {
      setSession((current) => {
        if (current !== null && current !== "loading") setNotice("Please log in again.");
        return null;
      });
    });
    void loadSession();
  }, [loadSession]);

  async function logout() {
    try {
      await api.logout();
    } finally {
      localStorage.removeItem("tg_conversation");
      setNotice(null);
      setSession(null);
    }
  }

  // A friend's group link works without an account, so it comes before login.
  if (route === "join") return <JoinPage token={joinTokenFromHash(window.location.hash)} />;

  if (loadError) return <ErrorState message={loadError} onRetry={loadSession} />;
  if (session === "loading") return <Loading label="Opening Twiggy Genie" />;
  if (session === null) {
    return (
      <LandingPage
        notice={notice}
        onLoggedIn={() => {
          setNotice(null);
          void loadSession();
        }}
      />
    );
  }

  // New users must choose a city and a diet before chatting.
  const profileComplete = session.city !== null && session.diet !== null;

  let page;
  if (route === "profile" || ((route === "chat" || route === "group") && !profileComplete)) {
    page = <ProfilePage profile={session} mustComplete={!profileComplete} onSaved={setSession} />;
  } else if (route === "orders") {
    page = <OrdersPage />;
  } else if (route === "connect") {
    page = <ConnectPage />;
  } else if (route === "group") {
    page = <GroupPage />;
  } else {
    page = <ChatPage profile={session} />;
  }

  return (
    <div className="app">
      {/* Not href="#main": the hash holds the page, so this moves focus instead. */}
      <button type="button" className="skip-link" onClick={() => document.getElementById("main")?.focus()}>
        Skip to content
      </button>
      <Header route={route} onLogout={logout} />
      {page}
    </div>
  );
}
