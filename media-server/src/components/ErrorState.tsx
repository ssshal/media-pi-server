import { AlertTriangle } from "lucide-react";

export default function ErrorState({ message, hint }: { message: string; hint?: string }) {
  return (
    <div className="glass mx-auto my-12 max-w-lg rounded-[24px] p-8 text-center">
      <AlertTriangle className="mx-auto h-8 w-8 text-warn" />
      <h3 className="mt-3 font-display text-xl">Something went wrong</h3>
      <p className="mt-2 text-sm text-ink-dim">{message}</p>
      {hint && <p className="mt-3 font-mono text-[11px] text-ink-faint">{hint}</p>}
    </div>
  );
}
