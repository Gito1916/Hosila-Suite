export function todayDateStr(): string {
  const d = new Date();
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

export function offsetDateStr(daysOffset: number): string {
  const d = new Date();
  d.setDate(d.getDate() + daysOffset);
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

export function startOfWeekStr(): string {
  const d = new Date();
  const day = d.getDay();
  const diff = day === 0 ? 6 : day - 1;
  d.setDate(d.getDate() - diff);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

function toYmd(d: Date): string {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

function parseYmdLocal(ymd: string): Date {
  const [y, m, day] = ymd.split('-').map(Number);
  return new Date(y || 2026, (m || 1) - 1, day || 1);
}

/** Previous completed Monday–Sunday audit week. */
export function lastCompletedWeekRange(): { from: string; to: string } {
  const monThisWeek = parseYmdLocal(startOfWeekStr());
  const prevMon = new Date(monThisWeek);
  prevMon.setDate(prevMon.getDate() - 7);
  const prevSun = new Date(monThisWeek);
  prevSun.setDate(prevSun.getDate() - 1);
  return { from: toYmd(prevMon), to: toYmd(prevSun) };
}

/** Shifts a custom week range by +/- N full 7-day weeks, keeping the selected start weekday (always 7 days: start -> start+6). */
export function shiftCustomWeekRange(
  currentFrom: string,
  weeksDelta: number,
): { from: string; to: string } {
  const start = parseYmdLocal(currentFrom);
  start.setDate(start.getDate() + weeksDelta * 7);
  const end = new Date(start);
  end.setDate(end.getDate() + 6);
  return { from: toYmd(start), to: toYmd(end) };
}

export function formatDateWithWeekday(ymd: string): string {
  const d = parseYmdLocal(ymd);
  if (Number.isNaN(d.getTime())) return ymd;
  return d.toLocaleDateString([], {
    weekday: 'short',
    month: 'short',
    day: 'numeric',
    year: 'numeric',
  });
}

export function countInclusiveDays(fromYmd: string, toYmdStr: string): number {
  const a = parseYmdLocal(fromYmd);
  const b = parseYmdLocal(toYmdStr);
  const diff = Math.round((b.getTime() - a.getTime()) / 86_400_000) + 1;
  return Number.isFinite(diff) && diff > 0 ? diff : 1;
}

export function startOfMonthStr(): string {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-01`;
}

export function parseLocalIso(iso: string): Date {
  const normalized = iso.includes('T') ? iso : iso.replace(' ', 'T');
  return new Date(normalized);
}

export function formatTimeShort(iso: string): string {
  const d = parseLocalIso(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
}

export function formatDateTimeShort(iso: string): string {
  const d = parseLocalIso(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleString([], {
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  });
}

export function minutesSince(iso: string): number {
  const d = parseLocalIso(iso);
  if (Number.isNaN(d.getTime())) return 0;
  return Math.max(0, Math.floor((Date.now() - d.getTime()) / 60000));
}

export function formatAge(iso: string): string {
  const mins = minutesSince(iso);
  if (mins < 1) return 'Just now';
  if (mins < 60) return `${mins}m`;
  const h = Math.floor(mins / 60);
  const m = mins % 60;
  return m === 0 ? `${h}h` : `${h}h ${m}m`;
}

export function formatQty(q: number): string {
  if (Number.isInteger(q)) return String(q);
  return Number(q.toFixed(2)).toString();
}

export function tabLabel(tableNo: string, customerName: string, number: string): string {
  const parts: string[] = [];
  if (tableNo.trim()) parts.push(`Table ${tableNo.trim()}`);
  if (customerName.trim()) parts.push(customerName.trim());
  return parts.length > 0 ? parts.join(' · ') : number;
}
