import { Link, useRouterState } from "@tanstack/react-router";

type NavLinkProps = {
  to: string;
  /** Match this path exactly instead of also matching its children. */
  end?: boolean;
  className?: string | ((state: { isActive: boolean }) => string);
  onClick?: () => void;
  children?: React.ReactNode;
};

/**
 * A <NavLink> with the same props as the react-router-dom one it replaces.
 *
 * TanStack's <Link> exposes active styling through `activeProps`, which merges
 * styles differently from a `className({ isActive })` callback. Rebuilding the
 * callback here keeps every existing nav style byte-identical, so swapping the
 * router cannot be mistaken for a styling change.
 */
export default function NavLink({ to, end = false, className, onClick, children }: NavLinkProps) {
  const pathname = useRouterState({ select: (s) => s.location.pathname });
  const base = to.replace(/\/$/, "");
  const isActive = end ? pathname === to : pathname === base || pathname.startsWith(base + "/");
  const resolved = typeof className === "function" ? className({ isActive }) : className;

  return (
    // `to` is validated against the generated route tree at the call sites; this
    // shim stays string-based so it can stand in for the old API verbatim.
    <Link to={to as never} onClick={onClick} className={resolved}>
      {children}
    </Link>
  );
}