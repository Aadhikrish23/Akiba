import { createContext, forwardRef, useCallback, useContext, useMemo, type ReactNode } from 'react';
import {
  Link as RouterLink,
  NavLink as RouterNavLink,
  Navigate as RouterNavigate,
  useLocation as useRouterLocation,
  useNavigate as useRouterNavigate,
  type Location,
  type NavigateOptions,
  type To,
} from 'react-router';

/**
 * Where Akiba sits in the address bar. Standalone it owns the whole site (`/`); inside Hina it is mounted at
 * `/app/akiba`, so every address Akiba builds (`/shelf`) must carry that prefix, and every address it reads back
 * must lose it. The pages keep writing plain `/shelf`; only this module knows about the prefix.
 */
interface Mount {
  /** `''` standalone, `/app/akiba` inside Hina. No trailing slash. */
  readonly base: string;
  /** True inside Hina: sign-in, sessions and account deletion belong to Hina there. */
  readonly embedded: boolean;
}

const MountContext = createContext<Mount>({ base: '', embedded: false });

export function MountProvider({
  basePath,
  children,
}: {
  readonly basePath: string;
  readonly children: ReactNode;
}) {
  const value = useMemo<Mount>(
    () => ({ base: basePath.replace(/\/+$/, ''), embedded: true }),
    [basePath],
  );
  return <MountContext.Provider value={value}>{children}</MountContext.Provider>;
}

export const useEmbedded = (): boolean => useContext(MountContext).embedded;

const withBase = (base: string, to: To): To => {
  if (base === '') return to;
  if (typeof to === 'string')
    return to.startsWith('/') ? `${base}${to === '/' ? '' : to}` || '/' : to;
  if (to.pathname?.startsWith('/') === true) {
    return { ...to, pathname: `${base}${to.pathname === '/' ? '' : to.pathname}` || '/' };
  }
  return to;
};

const withoutBase = (base: string, pathname: string): string => {
  if (base === '' || !pathname.startsWith(base)) return pathname;
  const rest = pathname.slice(base.length);
  return rest === '' ? '/' : rest.startsWith('/') ? rest : pathname;
};

export const Link = forwardRef<HTMLAnchorElement, React.ComponentProps<typeof RouterLink>>(
  function Link({ to, ...props }, ref) {
    const { base } = useContext(MountContext);
    return <RouterLink ref={ref} to={withBase(base, to)} {...props} />;
  },
);

export const NavLink = forwardRef<HTMLAnchorElement, React.ComponentProps<typeof RouterNavLink>>(
  function NavLink({ to, ...props }, ref) {
    const { base } = useContext(MountContext);
    return <RouterNavLink ref={ref} to={withBase(base, to)} {...props} />;
  },
);

export function Navigate({ to, ...props }: React.ComponentProps<typeof RouterNavigate>) {
  const { base } = useContext(MountContext);
  return <RouterNavigate to={withBase(base, to)} {...props} />;
}

export interface Navigator {
  (to: To, options?: NavigateOptions): void | Promise<void>;
  (delta: number): void | Promise<void>;
}

export function useNavigate(): Navigator {
  const { base } = useContext(MountContext);
  const navigate = useRouterNavigate();
  return useCallback(
    (to: To | number, options?: NavigateOptions) =>
      typeof to === 'number' ? navigate(to) : navigate(withBase(base, to), options),
    [base, navigate],
  );
}

/** The current location, with the mount prefix taken off the path. */
export function useLocation(): Location {
  const { base } = useContext(MountContext);
  const location = useRouterLocation();
  return useMemo(
    () =>
      base === '' ? location : { ...location, pathname: withoutBase(base, location.pathname) },
    [base, location],
  );
}

// Everything else is the router's own.
export {
  BrowserRouter,
  NavigationType,
  Outlet,
  Route,
  Routes,
  useNavigationType,
  useOutletContext,
  useParams,
  useSearchParams,
} from 'react-router';
