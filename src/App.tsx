import { HashRouter, Navigate, Route, Routes } from "react-router-dom";
import { ThemeProvider } from "./context/ThemeContext";
import { PreferencesProvider } from "./context/PreferencesContext";
import { ChatsProvider } from "./context/ChatsContext";
import { ToastProvider } from "./context/ToastContext";
import { AuthProvider, useAuth } from "./context/AuthContext";
import { LocationProvider } from "./context/LocationContext";
import AppShell from "./components/AppShell";
import { Spinner } from "./components/ui";
import Login from "./pages/Login";
import Chat from "./pages/Chat";
import Plans from "./pages/Plans";
import Life from "./pages/Life";
import Research from "./pages/Research";
import Nearby from "./pages/Nearby";
import Images from "./pages/Images";
import Audit from "./pages/Audit";
import SettingsPage from "./pages/Settings";

function Gate() {
  const { user, booting } = useAuth();
  if (booting) return <div className="boot"><Spinner label="Loading your workspace" /></div>;
  if (!user) return <Routes><Route path="*" element={<Login />} /></Routes>;
  return (
    <LocationProvider>
      <ChatsProvider>
      <Routes>
        <Route element={<AppShell />}>
          <Route index element={<Navigate to="/chat" replace />} />
          <Route path="chat" element={<Chat />} />
          <Route path="chat/:id" element={<Chat />} />
          <Route path="plans" element={<Plans />} />
          <Route path="life" element={<Chat lifeGuide />} />
          <Route path="life/chat/:id" element={<Chat lifeGuide />} />
          <Route path="life/memories" element={<Life />} />
          <Route path="research" element={<Research />} />
          <Route path="nearby" element={<Nearby />} />
          <Route path="images" element={<Images />} />
          <Route path="audit" element={<Audit />} />
          <Route path="settings" element={<SettingsPage />} />
          <Route path="*" element={<Navigate to="/chat" replace />} />
        </Route>
      </Routes>
      </ChatsProvider>
    </LocationProvider>
  );
}

// HashRouter keeps deep links working when the build is served by the backend's static folder,
// which has no "send every path to index.html" fallback.
export default function App() {
  return (
    <PreferencesProvider>
      <ThemeProvider>
        <ToastProvider>
          <AuthProvider>
            <HashRouter><Gate /></HashRouter>
          </AuthProvider>
        </ToastProvider>
      </ThemeProvider>
    </PreferencesProvider>
  );
}
