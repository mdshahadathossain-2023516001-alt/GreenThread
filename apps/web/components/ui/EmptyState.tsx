/** Nothing to show yet: a dashed "running stitch" edge, since nothing is recorded. */
export function EmptyState({ title, body, action }: { title: string; body?: string; action?: React.ReactNode }) {
  return (
    <div className="flex flex-col items-center gap-2 rounded-card border border-dashed border-ink-300 bg-cotton px-4 py-10 text-center">
      <p className="font-medium text-ink-800">{title}</p>
      {body && <p className="max-w-md text-sm text-ink-600">{body}</p>}
      {action}
    </div>
  );
}
