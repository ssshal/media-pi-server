import { NavLink, Route, Routes, useNavigate } from "react-router-dom";
import {
  LayoutDashboard, Film, UploadCloud, Settings as SettingsIcon, LogOut, Inbox, Clapperboard, Images
} from "lucide-react";
import { api } from "../../lib/api";
import Dashboard from "./Dashboard";
import Library from "./Library";
import Upload from "./Upload";
import EditMovie from "./EditMovie";
import Settings from "./Settings";
import CarouselPanel from "./CarouselPanel";
import { useSite } from "../../lib/site";

const NAV = [
  { to: "/admin", end: true, label: "Dashboard", icon: LayoutDashboard },
  { to: "/admin/library", end: false, label: "Library", icon: Film },
  { to: "/admin/upload", end: false, label: "Add a film", icon: UploadCloud },
  { to: "/admin/carousel", end: false, label: "Carousel", icon: Images },
  { to: "/admin/inbox", end: false, label: "Inbox", icon: Inbox },
  { to: "/admin/settings", end: false, label: "Settings", icon: SettingsIcon }
];

export default function AdminLayout({ onSignOut }: { onSignOut: () => void }) {
  const navigate = useNavigate();
  const { config } = useSite();

  const signOut = async () => {
    await api.admin.logout().catch(() => {});
    onSignOut();
    navigate("/admin");
  };

  return (
    <div className="mx-auto flex max-w-[1600px] flex-col gap-5 px-3 pt-4 lg:flex-row lg:px-5">
      {/* sidebar */}
      <aside className="glass h-fit shrink-0 rounded-[22px] p-3 lg:sticky lg:top-24 lg:w-[228px]">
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
                  isActive ? "bg-accent/15 text-accent" : "text-ink-dim hover:bg-white/5 hover:text-ink"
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
          className="mt-3 flex w-full items-center gap-2.5 rounded-[14px] px-3.5 py-2.5 text-[13px] text-ink-faint transition hover:bg-white/5 hover:text-danger"
        >
          <LogOut className="h-4 w-4" />
          Sign out
        </button>
      </aside>

      {/* content */}
      <div className="min-w-0 flex-1">
        <Routes>
          <Route index element={<Dashboard />} />
          <Route path="library" element={<Library />} />
          <Route path="upload" element={<Upload />} />
          <Route path="carousel" element={<CarouselPanel />} />
          <Route path="inbox" element={<Inbox2 />} />
          <Route path="movie/:id" element={<EditMovie />} />
          <Route path="settings" element={<Settings />} />
        </Routes>
      </div>
    </div>
  );
}

/** Small wrapper so the inbox route can live in the same file as the layout. */
function Inbox2() {
  return <Upload defaultTab="inbox" />;
}
