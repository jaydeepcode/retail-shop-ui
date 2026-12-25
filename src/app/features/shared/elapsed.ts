/**
 * Elapsed-time display for the vendor-pending states (design-vendor-gateway.md §6.1,
 * §6.2) — the counter's running "waiting 0:08…" during the first ~90s, and the
 * worklist/counter's static "last checked 1:04:12 ago" once automatic polling has
 * stopped. Framework-free, same reasoning as `idempotency-key.ts`: both the counter
 * and the worklist need exactly this, and a copy would drift.
 *
 * ⚠ Formats the DIFFERENCE given to it — it never reads the clock itself, so a test
 * (or a component skipping a tick) stays deterministic.
 */
export function formatElapsed(milliseconds: number): string {
  const totalSeconds = Math.max(0, Math.floor(milliseconds / 1000));
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = totalSeconds % 60;
  const pad = (value: number): string => String(value).padStart(2, '0');
  return hours > 0 ? `${hours}:${pad(minutes)}:${pad(seconds)}` : `${minutes}:${pad(seconds)}`;
}
