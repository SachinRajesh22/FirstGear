import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from 'react';
export type User = { id: number; role: 'admin' | 'staff' | 'instructor' | 'learner' | 'parent'; name: string; learnerId: number | null; instructorId: number | null; mustChange?: boolean };
const Ctx = createContext<{ user: User | null; login: (t: string, u: User) => void; logout: () => void }>(null as any);
export const useAuth = () => useContext(Ctx);
export function AuthProvider({ children }: { children: ReactNode }) {
  const [user, setUser] = useState<User | null>(() => { try { const u = JSON.parse(localStorage.getItem('fg_user') ?? 'null'); if (u && u.role === 'owner') u.role = 'admin'; return u; } catch { return null; } });
  const login = (t: string, u: User) => { localStorage.setItem('fg_token', t); localStorage.setItem('fg_user', JSON.stringify(u)); setUser(u); };
  const logout = () => { const t = localStorage.getItem('fg_token'); if (t) fetch('/api/auth/logout', { method: 'POST', headers: { Authorization: 'Bearer ' + t }, keepalive: true }).catch(() => {}); localStorage.removeItem('fg_token'); localStorage.removeItem('fg_user'); setUser(null); };
  // signing out (or in as someone else) in one tab applies to every open tab
  useEffect(() => { const on = (e: StorageEvent) => { if (e.key === 'fg_token' || e.key === 'fg_user' || e.key === null) { try { setUser(JSON.parse(localStorage.getItem('fg_user') ?? 'null')); } catch { setUser(null); } } }; window.addEventListener('storage', on); return () => window.removeEventListener('storage', on); }, []);
  // a saved sign-in is checked with the server when the app opens; if it is no longer valid the user is signed out
  useEffect(() => { const t = localStorage.getItem('fg_token'); if (!t) { if (localStorage.getItem('fg_user')) { localStorage.removeItem('fg_user'); setUser(null); } return; } fetch('/api/me', { headers: { Authorization: 'Bearer ' + t } }).then(r => { if (r.status === 401) { localStorage.removeItem('fg_token'); localStorage.removeItem('fg_user'); setUser(null); } }).catch(() => {}); }, []);
  return <Ctx.Provider value={{ user, login, logout }}>{children}</Ctx.Provider>;
}
/** Subscribes to server-sent events; calls fn on any event. */
export function useLive(fn: (e: any) => void) {
  useEffect(() => {
    const t = localStorage.getItem('fg_token'); if (!t) return;
    const es = new EventSource('/api/events?token=' + t); es.onmessage = m => { try { fn(JSON.parse(m.data)); } catch { /* ignore */ } };
    return () => es.close();
  }, []);
}
export function useLoad<T>(fn: () => Promise<T>, deps: any[] = []) {
  const [data, setData] = useState<T | null>(null); const [err, setErr] = useState(''); const [loading, setLoading] = useState(true);
  const reload = () => { setLoading(true); fn().then(d => { setData(d); setErr(''); }).catch(e => setErr(e.message)).finally(() => setLoading(false)); };
  useEffect(reload, deps);
  return { data, err, loading, reload, setData };
}

/** Connection state of the live (SSE) channel, optionally also delivering events. */
export function useLiveStatus(fn?: (e: any) => void) {
  const [on, setOn] = useState(false); const [ref] = useState(() => ({ current: fn })); ref.current = fn;
  useEffect(() => {
    const t = localStorage.getItem('fg_token'); if (!t) return;
    const es = new EventSource('/api/events?token=' + t); es.onopen = () => setOn(true); es.onerror = () => setOn(false);
    es.onmessage = m => { setOn(true); try { ref.current?.(JSON.parse(m.data)); } catch { /* ignore */ } };
    return () => es.close();
  }, []);
  return on;
}


