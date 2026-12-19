import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from 'react';
import { AlertTriangle, CheckCircle2, Info, XCircle, X } from 'lucide-react';
import { Btn, cx } from './ui';

type Kind = 'success' | 'error' | 'info' | 'warn';
type T = { id: number; kind: Kind; msg: ReactNode; title?: string };
type Api = { (msg: ReactNode, o?: { kind?: Kind; title?: string; ms?: number }): void; success: (m: ReactNode, title?: string) => void; error: (m: ReactNode, title?: string) => void; info: (m: ReactNode, title?: string) => void; warn: (m: ReactNode, title?: string) => void };
type ConfirmOpts = { title?: string; message?: ReactNode; confirmText?: string; cancelText?: string; danger?: boolean };
const ToastCtx = createContext<Api>(null as any); const ConfirmCtx = createContext<(o: ConfirmOpts | string) => Promise<boolean>>(null as any);
export const useToast = () => useContext(ToastCtx);
/** `const ask = useConfirm(); if (await ask({ title, message, danger: true })) ...` */
export const useConfirm = () => useContext(ConfirmCtx);

const ico: Record<Kind, ReactNode> = { success: <CheckCircle2 size={18} className="text-emerald-500" />, error: <XCircle size={18} className="text-red-500" />, info: <Info size={18} className="text-brand-500" />, warn: <AlertTriangle size={18} className="text-amber-500" /> };
const bar: Record<Kind, string> = { success: 'bg-emerald-500', error: 'bg-red-500', info: 'bg-brand-500', warn: 'bg-amber-500' };

export function ToastProvider({ children }: { children: ReactNode }) {
  const [list, setList] = useState<(T & { ms: number })[]>([]); const id = useRef(0);
  const dismiss = useCallback((i: number) => setList(l => l.filter(t => t.id !== i)), []);
  const push = useCallback(((msg: ReactNode, o: { kind?: Kind; title?: string; ms?: number } = {}) => { const i = ++id.current; setList(l => [...l.slice(-3), { id: i, kind: o.kind ?? 'info', msg, title: o.title, ms: o.ms ?? 4800 }]); }) as Api, []);
  const api = useRef(Object.assign(push, { success: (m: ReactNode, title?: string) => push(m, { kind: 'success', title }), error: (m: ReactNode, title?: string) => push(m, { kind: 'error', title, ms: 7000 }), info: (m: ReactNode, title?: string) => push(m, { kind: 'info', title }), warn: (m: ReactNode, title?: string) => push(m, { kind: 'warn', title }) })).current;
  const [cf, setCf] = useState<(ConfirmOpts & { resolve: (b: boolean) => void }) | null>(null);
  const ask = useCallback((o: ConfirmOpts | string) => new Promise<boolean>(res => setCf({ ...(typeof o === 'string' ? { message: o } : o), resolve: res })), []);
  const close = (b: boolean) => { cf?.resolve(b); setCf(null); };
  useEffect(() => { if (!cf) return; const f = (e: KeyboardEvent) => { if (e.key === 'Escape') close(false); if (e.key === 'Enter') close(true); }; addEventListener('keydown', f); return () => removeEventListener('keydown', f); }, [cf]);
  return <ToastCtx.Provider value={api}><ConfirmCtx.Provider value={ask}>{children}
    <div className="no-print pointer-events-none fixed inset-x-3 bottom-20 z-[100] flex flex-col items-center gap-2 sm:inset-x-auto sm:bottom-5 sm:right-5 sm:items-end md:bottom-5" aria-live="polite">
      {list.map(t => <ToastItem key={t.id} t={t} onClose={() => dismiss(t.id)} />)}</div>
    {cf && <div className="no-print fixed inset-0 z-[110] grid place-items-center bg-zinc-950/55 p-4 backdrop-blur-sm" style={{ animation: 'fade .15s both' }} onMouseDown={e => e.target === e.currentTarget && close(false)}>
      <div role="alertdialog" aria-modal="true" className="w-full max-w-sm rounded-2xl border border-zinc-200 bg-white p-5 shadow-[var(--shadow-lg)]" style={{ animation: 'modal-in .25s cubic-bezier(.3,1.3,.5,1) both' }}>
        <div className="flex items-start gap-3"><span className={cx('grid h-10 w-10 shrink-0 place-items-center rounded-full', cf.danger ? 'bg-red-100 text-red-600' : 'bg-brand-100 text-brand-600')}><AlertTriangle size={20} /></span>
          <div><h3 className="font-bold">{cf.title ?? 'Are you sure?'}</h3>{cf.message && <p className="mt-1 text-sm text-zinc-600">{cf.message}</p>}</div></div>
        <div className="mt-5 flex justify-end gap-2"><Btn variant="outline" autoFocus onClick={() => close(false)}>{cf.cancelText ?? 'Cancel'}</Btn><Btn variant={cf.danger ? 'danger' : 'solid'} onClick={() => close(true)}>{cf.confirmText ?? 'Confirm'}</Btn></div></div></div>}
  </ConfirmCtx.Provider></ToastCtx.Provider>;
}
function ToastItem({ t, onClose }: { t: T & { ms: number }; onClose: () => void }) {
  useEffect(() => { const h = setTimeout(onClose, t.ms); return () => clearTimeout(h); }, []);
  return <div role={t.kind === 'error' ? 'alert' : 'status'} className="pointer-events-auto relative flex w-full max-w-sm items-start gap-3 overflow-hidden rounded-xl border border-zinc-200 bg-white py-3 pl-4 pr-3 shadow-[var(--shadow-lg)]" style={{ animation: 'toast-in .3s cubic-bezier(.2,.9,.3,1.2) both' }}>
    <span className={cx('absolute inset-y-0 left-0 w-1', bar[t.kind])} /><span className="mt-0.5">{ico[t.kind]}</span>
    <div className="min-w-0 flex-1 text-sm">{t.title && <div className="font-bold">{t.title}</div>}<div className="text-zinc-600">{t.msg}</div></div>
    <button onClick={onClose} aria-label="Dismiss" className="rounded-md p-1 text-zinc-400 transition hover:bg-zinc-100 hover:text-zinc-700"><X size={14} /></button>
    <span className={cx('absolute bottom-0 left-0 h-0.5 origin-left', bar[t.kind])} style={{ width: '100%', animation: `shrinkx ${t.ms}ms linear forwards` }} /></div>;
}
