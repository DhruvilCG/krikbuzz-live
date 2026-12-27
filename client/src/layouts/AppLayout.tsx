import { useEffect, useState } from 'react';
import { Link, NavLink, Outlet, useLocation, useNavigate } from 'react-router-dom';
import { LogOut, Menu, Settings2, UserRound, WifiOff, X } from 'lucide-react';
import { motion } from 'framer-motion';
import { Notifications } from '../components/Notifications';
import { WelcomeTour } from '../components/WelcomeTour';
import { IconButton, LinkButton, Logo } from '../components/ui';
import { freshness } from '../services/api';
import { useAuth } from '../store/auth';

const NAV = [['/matches', 'Matches'], ['/teams', 'Teams']] as const;

export function AppLayout() {
  const { user, logout, expired, welcome, dismissWelcome } = useAuth();
  useEffect(() => { if (!welcome) return; const t = setTimeout(dismissWelcome, 6000); return () => clearTimeout(t); }, [welcome, dismissWelcome]);
  const [menu, setMenu] = useState(false);
  const [online, setOnline] = useState(navigator.onLine);
  const [stale, setStale] = useState(freshness.stale);
  useEffect(() => { freshness.listeners.add(setStale); return () => { freshness.listeners.delete(setStale); }; }, []);
  const { pathname } = useLocation();
  const navigate = useNavigate();
  useEffect(() => { setMenu(false); window.scrollTo(0, 0); }, [pathname]);
  // Escape closes the mobile menu and returns focus to its button.
  useEffect(() => {
    if (!menu) return;
    const esc = (e: KeyboardEvent) => { if (e.key === 'Escape') { setMenu(false); document.getElementById('menu-toggle')?.focus(); } };
    document.addEventListener('keydown', esc);
    return () => document.removeEventListener('keydown', esc);
  }, [menu]);
  useEffect(() => {
    const f = () => setOnline(navigator.onLine);
    window.addEventListener('online', f); window.addEventListener('offline', f);
    return () => { window.removeEventListener('online', f); window.removeEventListener('offline', f); };
  }, []);
  const links = [...NAV, ...(user?.role === 'ADMIN' ? [['/admin', 'Control room'] as const] : [])];
  const item = ({ isActive }: { isActive: boolean }) => `rounded-lg px-3 py-2 text-sm font-medium transition-colors ${isActive ? 'text-lime' : 'text-soft hover:text-fg'}`;
  return (
    <div className="flex min-h-dvh flex-col">
      <a href="#main" className="sr-only z-50 rounded-lg bg-lime px-4 py-2 font-semibold text-ink focus:not-sr-only focus:fixed focus:top-3 focus:left-3">Skip to content</a>
      <header className="sticky top-0 z-40 border-b border-line/70 bg-ink/90 backdrop-blur-lg">
        <div className="mx-auto flex h-16 max-w-[1440px] items-center gap-3 px-4 sm:px-6">
          <Link to="/" aria-label="Krikbuzz Live home"><Logo /></Link>
          <nav aria-label="Main" className="ml-6 hidden items-center gap-1 md:flex">{links.map(([to, label]) => <NavLink key={to} to={to} className={item}>{label}</NavLink>)}</nav>
          <span className="flex-1" />
          {user ? (
            <>
              <Notifications />
              <Link to="/profile" className="hidden items-center gap-2 rounded-xl px-2 py-1.5 text-sm font-medium hover:bg-raised md:flex"><span className="grid size-8 place-items-center rounded-full bg-emerald font-bold text-ink">{user.name[0].toUpperCase()}</span><span className="max-w-32 truncate">{user.name}</span></Link>
              <IconButton label="Sign out" className="max-md:hidden" onClick={() => { navigate('/'); logout(); }}><LogOut size={18} aria-hidden /></IconButton>
            </>
          ) : <><LinkButton to="/login" variant="ghost" size="sm" className="max-sm:hidden">Sign in</LinkButton><LinkButton to="/signup" size="sm">Sign up</LinkButton></>}
          <IconButton id="menu-toggle" label={menu ? 'Close menu' : 'Open menu'} aria-expanded={menu} aria-controls="mobile-menu" className="md:hidden" onClick={() => setMenu(!menu)}>{menu ? <X size={21} aria-hidden /> : <Menu size={21} aria-hidden />}</IconButton>
        </div>
        {menu && <nav id="mobile-menu" aria-label="Mobile" className="grid gap-1 border-t border-line p-3 md:hidden">{links.map(([to, label]) => <NavLink key={to} to={to} className={item}>{label}</NavLink>)}{user ? <><NavLink to="/profile" className={item}><span className="flex items-center gap-2"><UserRound size={16} aria-hidden />Profile</span></NavLink><button type="button" onClick={() => { navigate('/'); logout(); }} className="flex items-center gap-2 rounded-lg px-3 py-2 text-left text-sm font-medium text-soft"><LogOut size={16} aria-hidden />Sign out</button></> : <NavLink to="/login" className={item}>Sign in</NavLink>}</nav>}
        {!online && <p role="status" className="flex items-center justify-center gap-2 bg-warn px-4 py-1.5 text-center text-sm font-semibold text-ink"><WifiOff size={15} aria-hidden />You are offline. Scores shown are the last ones saved and are not updating.</p>}
        {online && stale && <p role="status" className="flex items-center justify-center gap-2 bg-warn px-4 py-1.5 text-center text-sm font-semibold text-ink"><WifiOff size={15} aria-hidden />Krikbuzz Live can't be reached right now. You're seeing scores saved earlier, and they are not updating.</p>}
        {welcome && user && <p role="status" className="flex items-center justify-center gap-3 bg-emerald px-4 py-1.5 text-center text-sm font-semibold text-ink">{welcome}<button type="button" onClick={dismissWelcome} aria-label="Dismiss" className="rounded px-1 hover:bg-black/10"><X size={14} aria-hidden /></button></p>}
        {online && expired && !user && <p role="status" className="bg-raised px-4 py-1.5 text-center text-sm">Your session ended. <Link className="font-semibold text-lime underline" to={`/login?next=${encodeURIComponent(pathname)}`}>Sign in again</Link></p>}
      </header>
      <motion.main id="main" tabIndex={-1} key={pathname} initial={{ opacity: 0, y: 8 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: 0.25 }} className="flex-1 outline-none"><Outlet /></motion.main>
      <WelcomeTour />
      <footer className="mt-16 border-t border-line">
        <div className="mx-auto flex max-w-[1440px] flex-wrap items-start justify-between gap-8 px-4 py-10 sm:px-6">
          <div className="max-w-sm"><Logo /><p className="mt-3 text-sm text-dim">Every match, team and player here is fictional and simulated. Krikbuzz Live does not show real fixtures.</p></div>
          <nav aria-label="Footer" className="grid grid-cols-2 gap-x-14 gap-y-2.5 text-sm text-soft">
            <Link className="hover:text-fg" to="/matches?show=live">Live matches</Link><Link className="hover:text-fg" to="/teams">Teams and players</Link>
            <Link className="hover:text-fg" to="/matches?show=upcoming">Upcoming</Link><Link className="hover:text-fg" to="/profile">Your profile</Link>
            <Link className="hover:text-fg" to="/matches?show=completed">Results</Link>{user?.role === 'ADMIN' && <Link className="flex items-center gap-1.5 hover:text-fg" to="/admin"><Settings2 size={14} aria-hidden />Control room</Link>}
          </nav>
        </div>
      </footer>
    </div>
  );
}
export const Page = ({ children, className = '' }: { children: React.ReactNode; className?: string }) => <div className={`mx-auto max-w-[1440px] px-4 pt-8 sm:px-6 ${className}`}>{children}</div>;
