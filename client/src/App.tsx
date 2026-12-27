import { Component, lazy, Suspense, useEffect, useRef, type ReactNode } from 'react';
import { BrowserRouter, Navigate, Route, Routes, useLocation } from 'react-router-dom';
import { MotionConfig } from 'framer-motion';
import { Empty, ErrorState, LinkButton, Skeleton } from './components/ui';
import { AppLayout, Page } from './layouts/AppLayout';
import LandingPage from './pages/LandingPage';
import { useAuth } from './store/auth';

const MatchesPage = lazy(() => import('./pages/MatchesPage'));
const MatchPage = lazy(() => import('./pages/MatchPage'));
const AuthPage = lazy(() => import('./pages/AuthPage'));
const ProfilePage = lazy(() => import('./pages/ProfilePage'));
const AdminPage = lazy(() => import('./pages/AdminPage'));
const TeamsPage = lazy(() => import('./pages/TeamsPages').then((m) => ({ default: m.TeamsPage })));
const PlayerPage = lazy(() => import('./pages/TeamsPages').then((m) => ({ default: m.PlayerPage })));

/** Convenience only: the API enforces the same rules on every request. */
function Protected({ admin, children }: { admin?: boolean; children: ReactNode }) {
  const user = useAuth((s) => s.user);
  const verified = useAuth((s) => s.verified);
  const expired = useAuth((s) => s.expired);
  const { pathname } = useLocation();
  // Signing out on this page goes home; arriving signed out, or a session that ended, asks to sign in.
  const signedInHere = useRef(Boolean(user));
  if (!user) return <Navigate to={signedInHere.current && !expired ? '/' : `/login?next=${encodeURIComponent(pathname)}`} replace />;
  // The role stored in the browser can be edited, so admin pages wait for the server's word.
  if (admin && !verified) return <Page><Skeleton className="h-96 !rounded-card" /><p className="sr-only" role="status">Checking your access</p></Page>;
  if (admin && user.role !== 'ADMIN') return <Page><Empty title="Administrators only">Your account cannot open the control room.</Empty></Page>;
  return children;
}
const NotFound = () => <Page><Empty title="That page is out of bounds"><p className="mb-5">The link may be old or mistyped.</p><LinkButton to="/">Back to the start</LinkButton></Empty></Page>;
/**
 * A page's code failed to download (offline, or replaced by a newer release) or crashed while
 * rendering: say so, instead of leaving a blank screen.
 */
class PageBoundary extends Component<{ children: ReactNode }, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError() { return { failed: true }; }
  componentDidCatch(err: unknown) { console.error('Page failed to load', err); }
  render() {
    if (!this.state.failed) return this.props.children;
    return <Page><ErrorState message={navigator.onLine ? 'This page could not be loaded. The site may have just been updated, or the server is unreachable.' : 'You are offline, and this page has not been saved on this device yet.'} onRetry={() => location.reload()} /></Page>;
  }
}
const Wait = ({ children }: { children: ReactNode }) => <PageBoundary><Suspense fallback={<Page><Skeleton className="h-96 !rounded-card" /></Page>}>{children}</Suspense></PageBoundary>;

export function App() {
  useEffect(() => { void useAuth.getState().verify(); }, []);
  return (
    <MotionConfig reducedMotion="user">
      <BrowserRouter>
        <Routes>
          <Route element={<AppLayout />}>
            <Route index element={<LandingPage />} />
            <Route path="login" element={<Wait><AuthPage key="login" mode="login" /></Wait>} />
            <Route path="signup" element={<Wait><AuthPage key="signup" mode="signup" /></Wait>} />
            <Route path="matches" element={<Wait><MatchesPage /></Wait>} />
            <Route path="matches/:id" element={<Wait><MatchPage /></Wait>} />
            <Route path="teams" element={<Wait><TeamsPage /></Wait>} />
            <Route path="players/:id" element={<Wait><PlayerPage /></Wait>} />
            <Route path="profile" element={<Protected><Wait><ProfilePage /></Wait></Protected>} />
            <Route path="admin" element={<Protected admin><Wait><AdminPage /></Wait></Protected>} />
            <Route path="*" element={<NotFound />} />
          </Route>
        </Routes>
      </BrowserRouter>
    </MotionConfig>
  );
}
