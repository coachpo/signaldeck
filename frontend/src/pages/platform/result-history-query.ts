export function localDateBoundary(value: string, end = false): string {
  if (!value) return "";
  const [year, month, day] = value.split("-").map(Number);
  if (!end) return new Date(year, month - 1, day).toISOString();
  // Midnight can be skipped. Construct the next boundary independently, then
  // subtract in UTC; the server's inclusive upper bound has microsecond precision.
  const next = new Date(year, month - 1, day + 1);
  return new Date(next.getTime() - 1).toISOString().replace("Z", "999Z");
}
export function localDateValue(value: string | null): string {
  if (!value) return "";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "";
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
}
