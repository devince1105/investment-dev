// Fugle 歷史 K 線一次最多查約一年。以「日曆年」切割而不是從今天往回推，
// 過去年份的查詢條件就不會每天改變，日、週、月線也能共用同一份快取。

export interface CandleWindow {
  from: string;
  to: string;
  /** 已經結束的年份，資料不會再變 */
  closed: boolean;
}

export function addDays(iso: string, days: number): string {
  const d = new Date(`${iso}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().split('T')[0];
}

/** 台北時區的 YYYY-MM-DD，避免伺服器用 UTC 時日期少一天 */
export function taipeiDate(d: Date): string {
  return new Date(d.getTime() + 8 * 60 * 60_000).toISOString().split('T')[0];
}

export function candleWindows(start: string, today: string): CandleWindow[] {
  const currentYear = Number(today.slice(0, 4));
  const windows: CandleWindow[] = [];
  for (let year = Number(start.slice(0, 4)); year < currentYear; year++) {
    windows.push({ from: `${year}-01-01`, to: `${year}-12-31`, closed: true });
  }
  windows.push({ from: `${currentYear}-01-01`, to: today, closed: false });
  return windows;
}
