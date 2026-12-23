import { Outlet, useNavigate } from "@tanstack/react-router";
import NavLink from "../../components/NavLink";
import {
  LayoutDashboard, Film, UploadCloud, Settings as SettingsIcon, LogOut, Inbox, Clapperboard, Images,
  Megaphone, Music, BookOpen, Tags, Activity
} from "lucide-react";
import { api } from "../../lib/api";
import { useSite } from "../../lib/site";

const NAV = [
  { to: "/admin", end: true, label: "Dashboard", icon: LayoutDashboard },
  // Server status sits beside the Dashboard rather than at the bottom of the
  // list: it is a status surface, not one of the editors (round 11).
  { to: "/admin/status", end: false, label: "Server status", icon: Activity },
  { to: "/admin/library", end: false, label: "Library", icon: Film },
  { to: "/admin/upload", end: false, label: "Add a film", icon: UploadCloud },
  { to: "/admin/categories", end: false, label: "Movie categories", icon: Tags },
  { to: "/admin/music", end: false, label: "Music", icon: Music },
  { to: "/admin/books", end: false, label: "Books", icon: BookOpen },
  { to: "/admin/carousel", end: false, label: "Carousel", icon: Images },
  { to: "/admin/ads", end: false, label: "Ads banner", icon: Megaphone },
  { to: "/admin/inbox", end: false, label: "Inbox", icon: Inbox },
  { to: "/admin/settings", end: false, label: "Settings", icon: SettingsIcon }
];

export default function AdminLayout({ onSignOut }: { onSignOut: () => void }) {
  const navigate = useNavigate();
  const { config } = useSite();

  const signOut = async () => {
    await api.admin.logout().catch(() => {});
    onSignOut();
    navigate({ to: "/admin" });
  };

  return (
    <div className="mx-auto flex max-w-[1600px] flex-col gap-5 px-3 pt-4 lg:flex-row lg:px-5">
      {/*
       * sidebar
       *
       * ⚠️ The stickiness deliberately lives on this wrapper and NOT on the
       * glass panel inside it. It used to be `lg:sticky` on the `<aside>`, and
       * it had never worked: `.glass` sets `position: relative` in the app's
       * own stylesheet, and while that CSS was unlayered it outranked every
       * Tailwind utility whatever the specificity — so `lg:sticky` was silently
       * discarded and the menu scrolled away with the page.
       *
       * The stylesheet now layers its component CSS correctly, which fixes
       * `.glass` for the whole app. This wrapper means the sidebar does not
       * *depend* on that fix holding: no positioning utility is competing with
       * `.glass` here at all, so the menu cannot go back to scrolling away
       * without someone deleting the wrapper.
       *
       * `h-fit` is what makes it stick: a flex item stretches to the container
       * by default, and an element already as tall as its parent has no room to
       * travel.
       */}
      <div className="shrink-0 lg:sticky lg:top-24 lg:h-fit lg:w-[228px]">
        <aside className="glass h-fit rounded-[22px] p-3">
          <div className="mb-2 flex items-center gap-2 px-2 py-2">
            <Clapperboard className="h-4 w-4 text-accent" />
            <span className="font-mono text-[10px] uppercase tracking-[0.16em] text-ink-faint">
              {config.siteName}
            </span>
          </div>

          <nav className="flex gap-1 overflow-x-auto lg:flex-col lg:overflow-visible">
            {NAV.map(({ to, end, label, icon: Icon }) => (
              <NavLink
                key={to}
                to={to}
                end={end}
                className={({ isActive }) =>
                  `flex shrink-0 items-center gap-2.5 rounded-[14px] px-3.5 py-2.5 text-[13px] transition ${
                    isActive ? "bg-accent/15 text-accent" : "text-ink-dim hover:bg-fill-strong hover:text-ink"
                  }`
                }
              >
                <Icon className="h-4 w-4" />
                {label}
              </NavLink>
            ))}
          </nav>

          <button
            onClick={() => void signOut()}
            className="mt-3 flex w-full items-center gap-2.5 rounded-[14px] px-3.5 py-2.5 text-[13px] text-ink-faint transition hover:bg-fill-strong hover:text-danger"
          >
            <LogOut className="h-4 w-4" />
            Sign out
          </button>
        </aside>
      </div>

      {/*
       * content — the admin child routes are matched by the parent /admin route
       *
       * ⚠️ `@container` is what makes the admin pages size themselves against
       * THIS column instead of the window. The column is 268px narrower than
       * the viewport once the rail is present, so a viewport breakpoint like
       * `lg:` or `xl:` fires far too early inside here — that is what produced
       * 74px poster cards at a 1024px window. `inline-size` containment is
       * safe here: the width comes from `flex-1`, not from the content, and
       * there is no `position: fixed` anywhere in the admin pages for the
       * layout containment to capture.
       */}
      <div className="@container min-w-0 flex-1">
        <Outlet />
      </div>
    </div>
  );
}
