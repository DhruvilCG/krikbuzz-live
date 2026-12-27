import { useLocation } from 'react-router-dom';
import { LinkButton } from '../ui';

export function SignInPrompt({ action }: { action: string }) {
  const { pathname } = useLocation();
  return <div className="flex flex-wrap items-center justify-between gap-3 border-t border-line p-4"><p className="text-sm text-soft">Sign in to {action}.</p><LinkButton size="sm" to={`/login?next=${encodeURIComponent(pathname)}`}>Sign in</LinkButton></div>;
}
