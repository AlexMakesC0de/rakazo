/** Whether the unstick watcher nudges stalled bots: WATCHER_MODE=on; off by default. */
export function watcherEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  const raw = env.WATCHER_MODE?.trim().toLowerCase();
  if (!raw || raw === "off") return false;
  if (raw === "on") return true;
  throw new Error(`WATCHER_MODE must be on or off, got "${raw}"`);
}
