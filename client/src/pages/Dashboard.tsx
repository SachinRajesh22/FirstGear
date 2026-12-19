import OwnerOverview from './OwnerOverview';
import { useState } from 'react'; import { Link } from 'react-router-dom'; import { AlertOctagon, AlertTriangle, CalendarPlus, CheckCircle2, Copy, IndianRupee, Printer, Receipt, Trophy, UserPlus, Users, Wallet, Sparkles, TrendingUp, Clock } from 'lucide-react';
import { api, fmtINR, dIST } from '../api'; import { useLoad, useLive, useAuth } from '../auth'; import { Btn, Card, Stat, Table, Badge, Progress, Spinner, ErrorMsg, Segmented, cx } from '../ui'; import { AreaChart } from '../charts'; import { greeting, firstName, ProgressRing } from '../fx'; import { useToast } from '../toast';
const quick = [['/app/schedule', 'New booking', CalendarPlus, 'from-indigo-500 to-violet-500'], ['/app/enquiries', 'Log enquiry', UserPlus, 'from-teal-500 to-emerald-500'], ['/app/billing', 'Record payment', IndianRupee, 'from-amber-500 to-orange-500'], ['/app/planner', 'Smart planner', Sparkles, 'from-fuchsia-500 to-pink-500'], ['/app/learners', 'Learners', Users, 'from-sky-500 to-indigo-500']] as const;
export default function Dashboard() {
  const { user } = useAuth(); const toast = useToast();
  const [period, setPeriod] = useState<'today' | 'week' | 'month'>('month');
  const { data: d, err, reload } = useLoad(() => api('/dashboard?period=' + period), [period]); const { data: al, reload: rAl } = useLoad(() => api('/alerts'));
  useLive(e => { if (['payment', 'lesson', 'breakdown', 'lead'].includes(e.type)) { reload(); rAl(); } });
  if (err) return <ErrorMsg>{err}</ErrorMsg>; if (!d) return <Spinner />;
  const conv = d.funnel.enquiries ? Math.round((d.funnel.converted / d.funnel.enquiries) * 100) : 0;
  const ft = d.firstTry.tested ? Math.round((d.firstTry.first_try / d.firstTry.tested) * 100) : 0;
  const share = () => { const t = `FirstGear (${period}): income ${fmtINR(d.income.total)}, dues ${fmtINR(d.owed.owed)}, ${d.lessons.n} lessons, enquiry conversion ${conv}%, first-try pass ${ft}%`; navigator.clipboard?.writeText(t); toast.success(t, 'Summary copied'); };
  const alerts: { sev: 'high' | 'med'; text: React.ReactNode }[] = al ? [
    ...(d.today.needs_reschedule > 0 ? [{ sev: 'high' as const, text: <><b>{d.today.needs_reschedule}</b> lessons today need rescheduling</> }] : []),
    ...al.vehicles.map((v: any) => ({ sev: (v.kind === 'status' ? 'high' : 'med') as 'high' | 'med', text: <><b>{v.label}</b>: {v.msg}</> })),
    ...al.licences.slice(0, 5).map((l: any) => ({ sev: (l.days < 0 ? 'high' : 'med') as 'high' | 'med', text: <><b>{l.name}</b> learner's licence {l.days < 0 ? 'expired' : `expires in ${l.days} days`}</> })),
    ...(al.overdueInvoices > 0 ? [{ sev: 'high' as const, text: <><b>{al.overdueInvoices}</b> overdue invoices</> }] : []), ...(al.leadsToFollow > 0 ? [{ sev: 'med' as const, text: <><b>{al.leadsToFollow}</b> enquiries to follow up</> }] : [])] : [];
  const total = d.income.total + d.owed.owed; const today = new Date();
  return <div className="space-y-5">
    <div className="relative overflow-hidden rounded-2xl bg-[image:var(--hero-grad)] p-5 text-white shadow-[var(--shadow-lg)] md:p-6">
      <div className="pointer-events-none absolute -right-10 -top-16 h-56 w-56 rounded-full bg-white/10 blur-sm" /><div className="pointer-events-none absolute bottom-[-60px] right-24 h-40 w-40 rounded-full bg-teal-300/20 blur-2xl" />
      <div className="relative flex flex-wrap items-center gap-4">
        <div className="mr-auto"><div className="text-sm font-medium text-white/70">{today.toLocaleDateString('en-IN', { weekday: 'long', day: 'numeric', month: 'long', timeZone: 'Asia/Kolkata' })}</div>
          <h1 className="mt-0.5 text-2xl font-extrabold tracking-tight md:text-3xl">{greeting()}, {firstName(user?.name)} <span className="inline-block origin-[70%_70%]" style={{ animation: 'wiggle 1.6s .6s 2' }}>👋</span></h1>
          <p className="mt-1 text-sm text-white/75">{d.lessons.n} lessons taught this {period === 'today' ? 'day' : period}, {fmtINR(d.owed.owed)} still to collect{d.today.needs_reschedule > 0 ? `, ${d.today.needs_reschedule} need rescheduling today` : ''}.</p></div>
        <div className="no-print flex flex-wrap gap-2"><Segmented size="sm" onDark className="!bg-white/15" value={period} onChange={setPeriod} options={[['today', 'Today'], ['week', 'This week'], ['month', 'This month']] as const} />
          <Btn size="sm" variant="outline" className="!border-white/30 !bg-white/10 !text-white hover:!bg-white/20" onClick={share}><Copy size={13} />Share</Btn><Btn size="sm" variant="outline" className="!border-white/30 !bg-white/10 !text-white hover:!bg-white/20" onClick={() => print()}><Printer size={13} />Print</Btn></div></div>
      <div className="no-print relative mt-5 grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-5">{quick.map(([to, l, Icon, g]) => <Link key={to} to={to} className="group flex items-center gap-2.5 rounded-xl border border-white/15 bg-white/10 px-3 py-2.5 text-sm font-semibold backdrop-blur transition duration-200 hover:-translate-y-0.5 hover:bg-white/20 active:scale-95"><span className={cx('grid h-8 w-8 place-items-center rounded-lg bg-gradient-to-br shadow transition-transform group-hover:rotate-6 group-hover:scale-110', g)}><Icon size={16} /></span>{l}</Link>)}</div>
    </div>
    <div className="grid grid-cols-2 gap-3 md:grid-cols-5">
      <Stat accent="indigo" icon={<Wallet size={15} />} label="Collected" value={fmtINR(d.income.total)} sub={`${d.income.n} payments`} /><Stat accent="rose" icon={<Receipt size={15} />} label="Still owed" value={fmtINR(d.owed.owed)} sub={`${d.owed.n} open invoices`} />
      <Stat accent="teal" icon={<Clock size={15} />} label="Lessons taught" value={d.lessons.n} sub={`${d.lessons.hours.toFixed(0)} hours`} /><Stat accent="amber" icon={<TrendingUp size={15} />} label="Enquiry to learner" value={conv + '%'} sub={`${d.funnel.converted} of ${d.funnel.enquiries}`} />
      <Stat accent="violet" icon={<Trophy size={15} />} label="First-try pass" value={ft + '%'} sub={`${d.firstTry.first_try} of ${d.firstTry.tested} tested`} /></div>
    <OwnerOverview />
    <div className="grid gap-4 lg:grid-cols-3">
      <Card title="Collections per day" icon={<TrendingUp size={14} />} className="lg:col-span-2" action={<span className="text-xs text-zinc-500">Hover the chart for daily totals</span>}>
        <AreaChart data={d.trend.map((t: any) => ({ label: dIST(t.day), value: t.income }))} format={fmtINR} height={210} />
        <div className="mt-2 flex justify-between text-[11px] text-zinc-500"><span>{d.trend[0]?.day}</span><span>{d.trend.at(-1)?.day}</span></div></Card>
      <Card title="Needs attention" icon={<AlertTriangle size={14} />} action={al && <Badge t={alerts.some(a => a.sev === 'high') ? 'red' : 'green'}>{alerts.length}</Badge>}>{al ? (alerts.length ? <ul className="-my-1 max-h-[300px] space-y-1.5 overflow-auto pr-1 text-sm">
        {alerts.map((a, i) => <li key={i} className={cx('rise flex items-start gap-2.5 rounded-lg border px-2.5 py-2', a.sev === 'high' ? 'border-red-200 bg-red-50 text-red-900' : 'border-amber-200 bg-amber-50 text-amber-900')} style={{ animationDelay: `${i * 40}ms` }}>
          {a.sev === 'high' ? <AlertOctagon size={16} className="mt-0.5 shrink-0 text-red-500" /> : <AlertTriangle size={16} className="mt-0.5 shrink-0 text-amber-500" />}<span>{a.text}</span></li>)}</ul> : <div className="flex flex-col items-center gap-2 py-8 text-sm text-zinc-500"><CheckCircle2 className="text-emerald-500" size={30} />All clear. Nothing needs attention.</div>) : <Spinner />}</Card></div>
    <div className="grid gap-4 lg:grid-cols-2">
      <Card title="Income per course"><Table head={['Course', 'Enrolments', 'Collected']}>{d.byCourse.map((c: any) => <tr key={c.name}><td className="font-medium">{c.name}</td><td>{c.enrolments}</td><td className="tabular-nums">{fmtINR(c.income)}</td></tr>)}</Table>
        <div className="mt-4 flex items-center gap-4"><ProgressRing value={d.income.total} max={Math.max(1, total)} size={84} stroke={9} color="#14b8a6" color2="#6366f1" label="Collected vs owed"><span className="text-sm font-extrabold">{Math.round((d.income.total / Math.max(1, total)) * 100)}%</span><span className="text-[9px] text-zinc-500">collected</span></ProgressRing>
          <div className="flex-1 space-y-2">{d.bySource.map((s: any) => <div key={s.source} className="text-xs"><div className="mb-0.5 flex justify-between"><span className="font-medium">{s.source}</span><span className="tabular-nums text-zinc-600">{fmtINR(s.amount)}</span></div><Progress value={s.amount} max={d.income.total} /></div>)}</div></div></Card>
      <Card title="Running cost per vehicle (fuel, service, repairs)"><Table head={['Vehicle', 'Lessons', 'Cost', 'Breakdowns']}>{d.cars.slice(0, 10).map((c: any) => <tr key={c.label}><td className="font-medium">{c.label}</td><td>{c.lessons}</td><td className="tabular-nums">{fmtINR(c.cost)}</td><td>{c.breakdowns >= 3 ? <Badge t="red">{c.breakdowns} repeat</Badge> : c.breakdowns}</td></tr>)}</Table></Card></div>
    <Card title="Instructor hours and pay"><Table head={['Instructor', 'Hours taught', 'Rate / hr', 'Pay due']}>{d.payroll.map((p: any) => <tr key={p.name}><td className="font-medium">{p.name}</td><td>{p.hours.toFixed(1)}</td><td>{fmtINR(p.hourly_rate)}</td><td className="font-bold tabular-nums">{fmtINR(p.pay)}</td></tr>)}</Table></Card>
  </div>;
}

