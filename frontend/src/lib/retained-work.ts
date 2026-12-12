// Pages keep unsaved drafts and unconfirmed command identities in module
// memory after their editor closes; a document reload would drop them silently.
const sources = new Set<() => boolean>();

// A recoverable command may still prevent an automatic reload without
// needing a manual refresh warning. Memory-only sources need both guards.
export function registerRetainedWork(hasWork: () => boolean, { warnOnUnload = false } = {}) {
  sources.add(hasWork);
  const warn = (event: BeforeUnloadEvent) => {
    if (!hasWork()) return;
    event.preventDefault();
    event.returnValue = "";
  };
  if (warnOnUnload) window.addEventListener("beforeunload", warn);
  return () => {
    sources.delete(hasWork);
    if (warnOnUnload) window.removeEventListener("beforeunload", warn);
  };
}

export function hasRetainedWork() {
  for (const hasWork of sources) if (hasWork()) return true;
  return false;
}
