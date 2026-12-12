/** Keep the existing creation URL distinct from a saved item with the same key. */
export function editorPath(base: "/workflow-packages" | "/scheduled-tasks", id: string) {
  const suffix = id.toLowerCase() === "new" ? "/edit" : "";
  return `${base}/${encodeURIComponent(id)}${suffix}`;
}
