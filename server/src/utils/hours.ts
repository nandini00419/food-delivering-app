/**
 * Parses HH:MM-HH:MM opening hours and checks if `now` falls within range.
 * Correctly handles overnight ranges like "18:00-02:00".
 */
export function isWithinOpenHours(openHours: string, now: Date = new Date()): boolean {
  const match = /^(\d{2}):(\d{2})-(\d{2}):(\d{2})$/.exec(openHours.trim());
  if (!match) return true;

  const startMin = Number.parseInt(match[1], 10) * 60 + Number.parseInt(match[2], 10);
  const endMin = Number.parseInt(match[3], 10) * 60 + Number.parseInt(match[4], 10);
  const currentMin = now.getHours() * 60 + now.getMinutes();

  if (startMin === endMin) return true;
  if (startMin < endMin) {
    return currentMin >= startMin && currentMin < endMin;
  }
  // Overnight window (e.g. 18:00-02:00)
  return currentMin >= startMin || currentMin < endMin;
}
