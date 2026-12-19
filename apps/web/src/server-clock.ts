// A kiosk's wall clock can be minutes ahead of the API. Anchor relative
// deadlines to the HTTP Date header and count elapsed time monotonically.
let anchor: { time: number; received: number } | undefined;

export function syncClock(header: string | null) {
  const time = Date.parse(header ?? "");
  if (Number.isFinite(time)) anchor = { time, received: performance.now() };
}

export function serverNow() {
  return anchor ? anchor.time + (performance.now() - anchor.received) : Date.now();
}
