export const fmtINR = (n: number | string) => '₹' + Math.round(Number(n)).toLocaleString('en-IN');
export const tIST = (d: string | Date, o: Intl.DateTimeFormatOptions = { hour: '2-digit', minute: '2-digit', hour12: false }) => new Date(d).toLocaleTimeString('en-GB', { timeZone: 'Asia/Kolkata', ...o });
export const dIST = (d: string | Date | null | undefined) => !d ? '-' : new Date(d).toLocaleDateString('en-IN', { timeZone: 'Asia/Kolkata', day: '2-digit', month: 'short', year: 'numeric' });
export const dtIST = (d: string | Date) => `${dIST(d)}, ${tIST(d)}`;
export const ymd = (d: Date = new Date()) => new Date(d.getTime() + 5.5 * 3600e3).toISOString().slice(0, 10);
export const addDays = (s: string, n: number) => { const d = new Date(s + 'T00:00:00Z'); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
export const minutesIST = (d: string | Date) => { const t = new Date(new Date(d).getTime() + 5.5 * 3600e3); return t.getUTCHours() * 60 + t.getUTCMinutes(); };

export async function api<T = any>(path: string, opts: { method?: string; body?: any } = {}): Promise<T> {
  const t = localStorage.getItem('fg_token');
  const r = await fetch('/api' + path, { method: opts.method ?? 'GET', headers: { 'Content-Type': 'application/json', ...(t ? { Authorization: 'Bearer ' + t } : {}) }, body: opts.body ? JSON.stringify(opts.body) : undefined });
  const data = await r.json().catch(() => ({}));
  if (!r.ok) { if (r.status === 401 && t) { localStorage.removeItem('fg_token'); localStorage.removeItem('fg_user'); location.href = '/login'; } throw new Error(data.error ?? 'Request failed'); }
  return data;
}
