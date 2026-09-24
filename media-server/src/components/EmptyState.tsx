import type { ReactNode } from "react";

export default function EmptyState({ icon, title, body, action }: {
  icon?: ReactNode; title: string; body?: string; action?: ReactNode;
}) {
  return (
    <div className="glass mx-auto my-16 max-w-xl rounded-[28px] px-8 py-14 text-center">
      {icon && <div className="mx-auto mb-4 grid h-14 w-14 place-items-center rounded-full bg-accent/10 text-accent">{icon}</div>}
      <h3 className="font-display text-2xl">{title}</h3>
      {body && <p className="mx-auto mt-2 max-w-sm text-sm text-ink-dim">{body}</p>}
      {action && <div className="mt-6">{action}</div>}
    </div>
  );
}
