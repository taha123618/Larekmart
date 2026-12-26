export default function StorefrontLoading() {
  return (
    <div
      role="status"
      aria-live="polite"
      aria-label="Loading page content"
      className="py-10 space-y-8"
    >
      <span className="sr-only">Loading...</span>
      <div className="h-8 w-48 rounded-xl bg-slate-200/70 dark:bg-slate-800/70 animate-pulse" />
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-5">
        {Array.from({ length: 8 }).map((_, index) => (
          <div
            key={index}
            className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white/70 dark:bg-slate-900/60 p-4 space-y-3"
          >
            <div className="aspect-square w-full rounded-xl bg-slate-200/70 dark:bg-slate-800/70 animate-pulse" />
            <div className="h-4 w-3/4 rounded bg-slate-200/70 dark:bg-slate-800/70 animate-pulse" />
            <div className="h-4 w-1/3 rounded bg-slate-200/70 dark:bg-slate-800/70 animate-pulse" />
          </div>
        ))}
      </div>
    </div>
  );
}
