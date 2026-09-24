/**
 * The living background: slow amber orbs drifting behind a deep-black stage.
 * Fixed and pointer-events:none, so it costs nothing to interact with.
 * Disabled by the Lite-mode toggle for low-powered devices.
 */
export default function Aurora() {
  return (
    <div aria-hidden className="pointer-events-none fixed inset-0 z-0 overflow-hidden">
      <div
        className="aurora-orb"
        style={{
          width: "46vw", height: "46vw", top: "-12vh", left: "-8vw",
          background: "radial-gradient(circle, color-mix(in srgb, var(--color-accent) 42%, transparent), transparent 68%)",
          opacity: 0.45
        }}
      />
      <div
        className="aurora-orb"
        style={{
          width: "38vw", height: "38vw", top: "34vh", right: "-10vw",
          background: "radial-gradient(circle, color-mix(in srgb, var(--color-accent-2) 38%, transparent), transparent 70%)",
          opacity: 0.34, animationDelay: "-9s", animationDuration: "32s"
        }}
      />
      <div
        className="aurora-orb"
        style={{
          width: "30vw", height: "30vw", bottom: "-10vh", left: "26vw",
          background: "radial-gradient(circle, color-mix(in srgb, var(--color-accent-3) 30%, transparent), transparent 72%)",
          opacity: 0.28, animationDelay: "-17s", animationDuration: "38s"
        }}
      />
    </div>
  );
}
