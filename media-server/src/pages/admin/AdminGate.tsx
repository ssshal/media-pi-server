import { useEffect, useState } from "react";
import { Loader2 } from "lucide-react";
import { api } from "../../lib/api";
import Login from "./Login";
import AdminLayout from "./AdminLayout";

type AuthState = "checking" | "anonymous" | "authenticated";

/**
 * The admin area is cookie-protected server-side; this only decides which view
 * to render. Public visitors never reach it because nothing links here.
 */
export default function AdminGate() {
  const [state, setState] = useState<AuthState>("checking");

  useEffect(() => {
    api.admin.me()
      .then(() => setState("authenticated"))
      .catch(() => setState("anonymous"));
  }, []);

  if (state === "checking") {
    return (
      <div className="grid min-h-[70vh] place-items-center">
        <Loader2 className="h-7 w-7 animate-spin text-accent" />
      </div>
    );
  }

  if (state === "anonymous") return <Login onSuccess={() => setState("authenticated")} />;
  return <AdminLayout onSignOut={() => setState("anonymous")} />;
}
