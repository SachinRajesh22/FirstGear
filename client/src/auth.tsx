import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from 'react';
export type User = { id: number; role: 'owner' | 'staff' | 'instructor' | 'learner' | 'parent'; name: string; learnerId: number | null; instructorId: number | null };
const Ctx = createContext<{ user: User | null; login: (t: string, u: User) => void; logout: () => void }>(null as any);
export const useAuth = () => useContext(Ctx);
export function AuthProvider({ children }: { children: ReactNode }) {
  const [user, setUser] = useState<User | null>(() => { try { return JSON.parse(localStorage.getItem('fg_user') ?? 'null'); } catch { return null; } });
  const login = (t: string, u: User) => { localStorage.setItem('fg_token', t); localStorage.setItem('fg_user', JSON.stringify(u)); setUser(u); };
  const logout = () => { localStorage.removeItem('fg_token'); localStorage.removeItem('fg_user'); setUser(null); };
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


