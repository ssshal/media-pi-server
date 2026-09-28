import { useState } from "react";
import { motion } from "framer-motion";
import { Lock, Loader2, ShieldCheck } from "lucide-react";
import Glass from "../../components/Glass";
import { api } from "../../lib/api";

export default function Login({ onSuccess }: { onSuccess: () => void }) {
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await api.admin.login(password);
      onSuccess();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="grid min-h-[80vh] place-items-center px-4">
      <motion.div
        initial={{ opacity: 0, y: 24, scale: 0.97 }}
        animate={{ opacity: 1, y: 0, scale: 1 }}
        transition={{ type: "spring", stiffness: 240, damping: 26 }}
        className="w-full max-w-sm"
      >
        <Glass className="p-8" rounded="rounded-[28px]">
          <div className="mb-6 text-center">
            <span className="mx-auto grid h-12 w-12 place-items-center rounded-2xl bg-gradient-to-br from-accent to-accent-2 shadow-[0_0_28px_color-mix(in_srgb,var(--color-accent)_45%,transparent)]">
              <Lock className="h-5 w-5 text-on-accent" />
            </span>
            <h1 className="mt-4 font-display text-2xl">Control room</h1>
            <p className="mt-1 text-[13px] text-ink-dim">Enter the admin password to continue</p>
          </div>

          <form onSubmit={submit} className="space-y-3">
            <input
              type="password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              autoFocus
              placeholder="Admin password"
              aria-label="Admin password"
              className="w-full rounded-full border border-stroke bg-fill px-5 py-3 text-sm text-ink placeholder:text-ink-faint focus:border-accent/60 focus:outline-none focus:ring-1 focus:ring-accent/40"
            />
            {error && <p className="px-2 text-[12px] text-danger">{error}</p>}
            <button
              type="submit"
              disabled={busy || !password}
              className="accent-glow inline-flex w-full items-center justify-center gap-2 rounded-full bg-gradient-to-r from-accent to-accent-2 py-3 text-sm font-semibold text-on-accent transition hover:scale-[1.02] disabled:opacity-40 disabled:hover:scale-100"
            >
              {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : <ShieldCheck className="h-4 w-4" />}
              Sign in
            </button>
          </form>

          <p className="mt-5 text-center font-mono text-[10px] leading-relaxed text-ink-faint">
            Set ADMIN_PASSWORD in .env<br />then restart the container
          </p>
        </Glass>
      </motion.div>
    </div>
  );
}
