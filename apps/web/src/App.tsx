import type { ApiClient } from '@akiba/api-client';
import { useEffect } from 'react';
import { useAssistant } from './components/assistant/AssistantProvider';
import {
  BrowserRouter,
  Link,
  Navigate,
  Route,
  Routes,
  useEmbedded,
  useLocation,
  NavigationType,
  useNavigationType,
} from './lib/router';
import { AuthProvider } from './auth/AuthContext';
import { AppShell } from './layout/AppShell';
import { ApiProvider } from './lib/api';
import { usePageTitle } from './lib/page';
import {
  ForgotPasswordPage,
  LoginPage,
  RegisterPage,
  ResetPasswordPage,
  VerifyEmailPage,
} from './pages/auth';
import { CharacterPage, StudioPage } from './pages/Explore';
import { FranchisePage } from './pages/Franchise';
import { HomePage } from './pages/Home';
import { OnAirPage } from './pages/OnAir';
import { CurrentSeasonRedirect, SeasonChartPage } from './pages/SeasonChart';
import { AccountDeletedPage, RestorePage, SharedPage } from './pages/Public';
import { SettingsPage } from './pages/Settings';
import { ShelfPage } from './pages/Shelf';
import { TitlePage } from './pages/TitlePage';

function NotFoundPage() {
  usePageTitle('Page not found');
  return (
    <main id="main" className="mx-auto max-w-md" style={{ padding: '64px var(--gutter)' }}>
      <h1 className="h-title">Page not found</h1>
      <p className="text-mute mt-2">There is nothing at this address.</p>
      <p className="mt-6">
        <Link to="/" className="underline underline-offset-4">
          Go to Akiba
        </Link>
      </p>
    </main>
  );
}

/**
 * An old address (Library, Discover, Schedule, Inbox) goes to the page that took it over, keeping
 * its filters: Discover's open the Shelf's "Find more".
 */
function Moved({ to, find = false }: { to: string; find?: boolean }) {
  const { search } = useLocation();
  const params = new URLSearchParams(search);
  params.delete('view');
  params.delete('tab');
  if (find) params.set('lens', 'find');
  const query = params.toString();
  return <Navigate to={query === '' ? to : `${to}?${query}`} replace />;
}

/**
 * The old assistant address (`/assistant`) goes Home with the assistant panel open: the assistant
 * is a panel now, not a page, so old links and bookmarks still lead to it.
 */
function AssistantRedirect() {
  const { openPanel } = useAssistant();
  useEffect(() => {
    openPanel();
  }, [openPanel]);
  return <Navigate to="/" replace />;
}

/**
 * A new page opens at its top. Back and Forward keep the browser's own restored position, and a
 * change of only the query (a filter) stays where it is.
 */
function ScrollToTopOnVisit() {
  const { pathname } = useLocation();
  const type = useNavigationType();
  useEffect(() => {
    if (type === NavigationType.Pop) return;
    try {
      window.scrollTo(0, 0);
    } catch {
      // No layout (a test DOM): nothing to scroll.
    }
  }, [pathname, type]);
  return null;
}

/** Every route of the app. Rendered inside a router by `App` (browser) and by the tests (memory). */
export function AppRoutes() {
  // Inside Hina, sign-in, recovery and public share pages are Hina's: only the app itself is mounted.
  const embedded = useEmbedded();
  return (
    <>
      <ScrollToTopOnVisit />
      <Routes>
        {!embedded && (
          <>
            <Route path="/login" element={<LoginPage />} />
            <Route path="/register" element={<RegisterPage />} />
            <Route path="/verify-email" element={<VerifyEmailPage />} />
            <Route path="/forgot-password" element={<ForgotPasswordPage />} />
            <Route path="/reset-password" element={<ResetPasswordPage />} />
            <Route path="/restore" element={<RestorePage />} />
            <Route path="/account-deleted" element={<AccountDeletedPage />} />
            <Route path="/shared/:token" element={<SharedPage />} />
          </>
        )}
        <Route element={<AppShell />}>
          <Route index element={<HomePage />} />
          <Route path="shelf" element={<ShelfPage />} />
          <Route path="on-air" element={<OnAirPage />} />
          <Route path="assistant" element={<AssistantRedirect />} />
          <Route path="library" element={<Moved to="/shelf" />} />
          <Route path="discover" element={<Moved to="/shelf" find />} />
          <Route path="schedule" element={<Moved to="/on-air" />} />
          <Route path="inbox" element={<Moved to="/on-air" />} />
          <Route path="settings" element={<SettingsPage />} />
          <Route path="discover/season" element={<CurrentSeasonRedirect />} />
          <Route path="discover/season/:year/:season" element={<SeasonChartPage />} />
          <Route path="title/:titleId" element={<TitlePage />} />
          <Route path="franchise/:franchiseId" element={<FranchisePage />} />
          <Route path="studio/:studioId" element={<StudioPage />} />
          <Route path="character/:characterId" element={<CharacterPage />} />
        </Route>
        <Route path="*" element={<NotFoundPage />} />
      </Routes>
    </>
  );
}

export function App({ client }: { client: ApiClient }) {
  return (
    <ApiProvider client={client}>
      <AuthProvider>
        <BrowserRouter>
          <AppRoutes />
        </BrowserRouter>
      </AuthProvider>
    </ApiProvider>
  );
}
