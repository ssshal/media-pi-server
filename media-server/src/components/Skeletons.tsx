export function PosterSkeleton({ width = "w-[168px] sm:w-[190px] lg:w-[212px]" }: { width?: string }) {
  return (
    <div className={`${width} shrink-0`}>
      <div className="skeleton aspect-[2/3] w-full rounded-[18px]" />
      <div className="skeleton mt-2.5 h-4 w-3/4 rounded" />
      <div className="skeleton mt-2 h-3 w-1/2 rounded" />
    </div>
  );
}

export function RowSkeleton({ count = 6 }: { count?: number }) {
  return (
    <div className="flex gap-4 px-4 sm:px-6 lg:px-10">
      {Array.from({ length: count }).map((_, i) => <PosterSkeleton key={i} />)}
    </div>
  );
}

/** Reserves the carousel's exact height while the slides are being fetched. */
export function HeroSkeleton() {
  return <div className="skeleton -mt-[72px] h-[clamp(300px,58vh,640px)] w-full rounded-none" />;
}

export function BlockSkeleton({ className = "h-32" }: { className?: string }) {
  return <div className={`skeleton ${className} rounded-[20px]`} />;
}
