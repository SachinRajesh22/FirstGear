// Pure scheduling core: no DB access. All times are minutes after 00:00 IST of the planned day.
//
// Tier 1  HARD constraints   (check*): never violated by the generator
// Tier 2  SERVED WEIGHT      sum over lessons of (1 + w.priority * P) * (0.5 if woman-instructor consent is still needed)
// Tier 3  SOFT objective     explicit weighted sum, see objective() / incrementalTerms(). Maximised.
//         soft = w.margin*margin + w.continuity*(continuity + 0.5*vehicleFit) + w.preference*pref + w.stability*stability
//                - w.travel*travelMin/30 - w.idle*idleMin/60 - w.utilization*sum(load^2)/20 - w.operating*(newInstructors + 0.5*newVehicles)
// Solutions are compared lexicographically: (served weight, soft).
import { travelMinutes, SCHOOL } from '../../geo.js';
import { SHIFTS } from '../../rules.js';
import type { PrioResult } from './priority.js';

export type Loc = { lat: number; lng: number };
export const STEP = 15;
export const hm = (m: number) => `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;

export interface Lrn {
  id: number; name: string; enrollmentId: number; courseCode: string; vtype: 'car' | 'scooter'; minutes: number; remaining: number;
  loc: Loc; pickup: string | null; availDays: number[]; availFrom: number; availTo: number; availSlots: number[] | null;
  prefGender: 'F' | 'M' | null; needTrans: string | null; prefInstructor: number | null; primaryInstructor: number | null;
  histInstr: number[]; histVeh: number[]; done: number; usualMin: number | null; prio: PrioResult; due: boolean; dueReason: string;
}
export interface Instr { id: number; name: string; gender: 'F' | 'M'; shift: 'morning' | 'evening'; rate: number; quals: string[]; weeklyDays: number[]; onLeave: boolean; active: boolean; cal: boolean; calSlots: number[] | null }
export interface Veh { id: number; label: string; type: 'car' | 'scooter'; transmission: string; status: string; load?: number }
export interface Item { key: string; learnerId: number; name: string; instructorId: number; vehicleId: number | null; start: number; end: number; loc: Loc; fixed: boolean; lessonId?: number; consent?: boolean; locked?: boolean }
export interface Ctx {
  date: string; dow: number; dayStartMs: number; open: boolean; openMin: number; closeMin: number; notBefore: number;
  buffer: number; breakMin: number; ow: Record<string, number>; pw: { priority: number } & Record<string, number>;
  rev: Record<string, number>; vc: Record<string, number>;
  instr: Map<number, Instr>; veh: Map<number, Veh>; lrn: Map<number, Lrn>;
}
export type Violation = { code: string; severity: 'hard' | 'override'; message: string };

const tcache = new Map<string, number>();
export const travel = (a: Loc, b: Loc) => {
  if (a === b) return 0;
  const k = `${a.lat},${a.lng},${b.lat},${b.lng}`; let v = tcache.get(k);
  if (v === undefined) { v = travelMinutes(a, b); tcache.set(k, v); if (tcache.size > 50000) tcache.clear(); }
  return v;
};
export const need = (ctx: Ctx, a: Loc, b: Loc) => travel(a, b) + ctx.buffer;

export class State {
  byI = new Map<number, Item[]>(); byV = new Map<number, Item[]>(); byL = new Map<number, Item[]>();
  private ins(m: Map<number, Item[]>, k: number, it: Item) { const a = m.get(k) ?? []; a.push(it); a.sort((x, y) => x.start - y.start); m.set(k, a); }
  private del(m: Map<number, Item[]>, k: number, it: Item) { const a = m.get(k); if (a) { const i = a.indexOf(it); if (i >= 0) a.splice(i, 1); } }
  add(it: Item) { this.ins(this.byI, it.instructorId, it); if (it.vehicleId != null) this.ins(this.byV, it.vehicleId, it); this.ins(this.byL, it.learnerId, it); }
  remove(it: Item) { this.del(this.byI, it.instructorId, it); if (it.vehicleId != null) this.del(this.byV, it.vehicleId, it); this.del(this.byL, it.learnerId, it); }
  all(): Item[] { return [...this.byI.values()].flat(); }
  proposed(): Item[] { return this.all().filter(i => !i.fixed); }
}

/** An instructor's calendar lists the hours they are free; a lesson fits only if every hour it touches is free. */
export function calCovers(slots: number[] | null, start: number, end: number) {
  if (!slots) return false;
  for (let h = Math.floor(start / 60); h * 60 < end; h++) if (!slots.includes(h * 60)) return false;
  return true;
}
// ---------- hard constraints ----------
/** A weekday off is overridden when the instructor has marked that exact date as free on their calendar. */
const worksOn = (ctx: Ctx, i: Instr) => i.weeklyDays.includes(ctx.dow) || (i.cal && !!i.calSlots);
export function eligibleInstructors(ctx: Ctx, L: Lrn): Instr[] {
  return [...ctx.instr.values()].filter(i => i.active && !i.onLeave && worksOn(ctx, i) && i.quals.includes(L.vtype) && (!L.primaryInstructor || i.id === L.primaryInstructor) && (!i.cal || !!i.calSlots));
}
export function eligibleVehicles(ctx: Ctx, L: Lrn): Veh[] {
  return [...ctx.veh.values()].filter(v => v.status === 'available' && v.type === L.vtype && (!L.needTrans || v.transmission === L.needTrans));
}
/** Day-level and learner-level checks (independent of instructor/vehicle). */
export function checkBase(ctx: Ctx, st: State, L: Lrn, start: number, out: Violation[], ignore?: Item) {
  const end = start + L.minutes;
  if (!ctx.open) out.push({ code: 'closed', severity: 'hard', message: 'School is closed on this day' });
  if (start < ctx.openMin || end > ctx.closeMin) out.push({ code: 'window', severity: 'hard', message: `Lessons must fall between ${hm(ctx.openMin)} and ${hm(ctx.closeMin)}` });
  else if (start < ctx.notBefore) out.push({ code: 'past', severity: 'hard', message: 'Start time is in the past' });
  if (L.availSlots && !L.availSlots.includes(start))
    out.push({ code: 'availability', severity: 'override', message: `${L.name} did not select the ${hm(start)} slot on this day` });
  if (!L.availSlots && (!L.availDays.includes(ctx.dow) || start < L.availFrom || end > L.availTo))
    out.push({ code: 'availability', severity: 'override', message: `${L.name} said they are available ${hm(L.availFrom)}-${hm(L.availTo)} ${L.availDays.includes(ctx.dow) ? '' : '(not on this weekday)'}`.trim() });
  for (const o of st.byL.get(L.id) ?? []) if (o !== ignore && o.start < end && o.end > start)
    out.push({ code: 'learner_overlap', severity: 'hard', message: `${L.name} already has a lesson ${hm(o.start)}-${hm(o.end)}` });
}
function checkList(ctx: Ctx, list: Item[], who: string, label: string, x: { start: number; end: number; loc: Loc }, out: Violation[], ignore?: Item) {
  for (const o of list) {
    if (o === ignore) continue;
    if (o.start < x.end && o.end > x.start) { out.push({ code: who + '_overlap', severity: 'hard', message: `${label} is already busy ${hm(o.start)}-${hm(o.end)} (${o.name})` }); continue; }
    const gap = o.end <= x.start ? x.start - o.end : o.start - x.end;
    const n = o.end <= x.start ? need(ctx, o.loc, x.loc) : need(ctx, x.loc, o.loc);
    if (gap < n) out.push({ code: who + '_travel', severity: 'hard', message: `Not enough time to reach this pickup: ${label} has ${gap} min between the lessons at ${hm(Math.min(o.end, x.end))} but needs ${n} (${travel(o.loc, x.loc)} min travel + ${ctx.buffer} min pickup buffer)` });
  }
}
export function checkInstructor(ctx: Ctx, st: State, L: Lrn, I: Instr, start: number, out: Violation[], ignore?: Item) {
  const end = start + L.minutes;
  if (!I.active) out.push({ code: 'instructor_inactive', severity: 'hard', message: `${I.name} is not active` });
  if (I.onLeave) out.push({ code: 'leave', severity: 'hard', message: `${I.name} is on leave` });
  if (!worksOn(ctx, I)) out.push({ code: 'day_off', severity: 'hard', message: `${I.name} does not work this weekday` });
  if (!I.quals.includes(L.vtype)) out.push({ code: 'qualification', severity: 'hard', message: `${I.name} is not qualified for ${L.vtype}` });
  if (L.primaryInstructor && L.primaryInstructor !== I.id) out.push({ code: 'one_instructor', severity: 'hard', message: `${L.name} keeps the same instructor for the whole course` });
  if (I.cal && !calCovers(I.calSlots, start, end)) out.push({ code: 'instructor_calendar', severity: 'hard', message: `${I.name} marked themselves free only at other times on this day` });
  const [a, b] = SHIFTS[I.shift];
  if (start < a * 60 || end > b * 60) out.push({ code: 'shift', severity: 'hard', message: `${I.name} works the ${I.shift} shift (${a}:00-${b}:00)` });
  const list = st.byI.get(I.id) ?? [];
  const x = { start, end, loc: L.loc };
  const before = out.length;
  checkList(ctx, list, 'instructor', I.name, x, out, ignore);
  if (out.length === before && list.length >= 3) {      // break rule: any 4 consecutive lessons need one gap with >= break_minutes slack
    const l2 = list.filter(o => o !== ignore); const tmp: any = { ...x, name: L.name, key: '' };
    const arr = [...l2, tmp].sort((p, q) => p.start - q.start); const idx = arr.indexOf(tmp);
    for (let w = Math.max(0, idx - 3); w <= idx && w + 3 < arr.length; w++) {
      let ok = false; for (let k = w; k < w + 3; k++) if (arr[k + 1].start - arr[k].end - need(ctx, arr[k].loc, arr[k + 1].loc) >= ctx.breakMin) ok = true;
      if (!ok) { out.push({ code: 'break_rule', severity: 'override', message: `${I.name} would have 4 back-to-back lessons without a ${ctx.breakMin} min break` }); break; }
    }
  }
}
export function checkVehicle(ctx: Ctx, st: State, L: Lrn, V: Veh, start: number, out: Violation[], ignore?: Item) {
  if (V.status !== 'available') out.push({ code: 'vehicle_status', severity: 'hard', message: `${V.label} is ${V.status}` });
  if (V.type !== L.vtype) out.push({ code: 'vehicle_type', severity: 'hard', message: `${V.label} is a ${V.type}, course needs a ${L.vtype}` });
  if (L.needTrans && V.transmission !== L.needTrans) out.push({ code: 'transmission', severity: 'hard', message: `${L.name} needs ${L.needTrans} transmission, ${V.label} is ${V.transmission}` });
  checkList(ctx, st.byV.get(V.id) ?? [], 'vehicle', V.label, { start, end: start + L.minutes, loc: L.loc }, out, ignore);
}
export function checkAll(ctx: Ctx, st: State, L: Lrn, I: Instr, V: Veh, start: number, ignore?: Item): Violation[] {
  const out: Violation[] = []; checkBase(ctx, st, L, start, out, ignore); checkInstructor(ctx, st, L, I, start, out, ignore); checkVehicle(ctx, st, L, V, start, out, ignore); return out;
}

// ---------- soft objective ----------
export interface Terms {
  margin: number; continuity: number; vfit: number; pref: number; stability: number; travel: number; idle: number; balance: number; operating: number;
  soft: number; consent: boolean;
  raw: { marginInr: number; contShare: number; vfitShare: number; stage: string; travelMin: number; idleMin: number; load: number; usualGapMin: number | null; genderMatch: boolean | null; instrMatch: boolean | null };
}
const cap01 = (x: number) => Math.max(0, Math.min(1, x));
/** Terms that depend only on (learner, instructor, vehicle, start), not on the rest of the schedule. */
export function localTerms(ctx: Ctx, L: Lrn, I: Instr, V: Veh, start: number) {
  const w = ctx.ow;
  const rev = ctx.rev[L.courseCode === 'RF' ? 'refresher' : L.vtype] ?? 375;
  const cost = I.rate * L.minutes / 60 + (ctx.vc['fuel_' + L.vtype] ?? 0) + (ctx.vc['wear_' + L.vtype] ?? 0);
  const marginInr = rev - cost, margin = w.margin * cap01(marginInr / rev);
  const hi = L.histInstr; let contShare = hi.length ? hi.filter(x => x === I.id).length / hi.length : (L.primaryInstructor === I.id ? 0.8 : 0);
  const continuity = w.continuity * contShare;
  // adaptive vehicle rotation: beginner -> familiar, intermediate -> gradual variety, advanced -> diverse
  const stage = L.done < 6 ? 'beginner' : L.done < 13 ? 'intermediate' : 'advanced';
  const hv = L.histVeh.slice(0, stage === 'beginner' ? 3 : 5); const share = hv.length ? hv.filter(x => x === V.id).length / hv.length : 0;
  const vfitRaw = !hv.length ? 0.5 : stage === 'beginner' ? share : stage === 'intermediate' ? 1 - Math.min(1, Math.abs(share - 0.4) / 0.6) : 1 - share;
  const vfit = 0.5 * w.continuity * vfitRaw;
  let pref = 0, genderMatch: boolean | null = null, instrMatch: boolean | null = null;
  if (L.prefGender) { genderMatch = I.gender === L.prefGender; pref += genderMatch ? 1 : -3; }
  if (L.prefInstructor) { instrMatch = I.id === L.prefInstructor; pref += instrMatch ? 1 : -0.5; }
  pref *= w.preference;
  const usualGap = L.usualMin == null ? null : Math.abs(start - L.usualMin);
  const stability = w.stability * (usualGap == null ? 0.5 : cap01(1 - usualGap / 360));
  const consent = !!L.prefGender && !genderMatch;
  return { margin, continuity, vfit, pref, stability, consent, raw: { marginInr, contShare, vfitShare: share, stage, usualGapMin: usualGap, genderMatch, instrMatch } };
}
const idleOf = (ctx: Ctx, a: Item | { end: number; loc: Loc }, b: Item | { start: number; loc: Loc }) => Math.max(0, (b as any).start - (a as any).end - need(ctx, a.loc, b.loc));
/** Exact marginal change of the global objective when adding lesson x to instructor I's list `list` (travel, idle, balance, operating). */
export function contextTerms(ctx: Ctx, list: Item[], L: Lrn, start: number, vehListEmpty: boolean) {
  const w = ctx.ow; const end = start + L.minutes; const x = { start, end, loc: L.loc };
  let prev: Item | undefined, next: Item | undefined;
  for (const o of list) { if (o.end <= start) prev = o; else if (o.start >= end && !next) next = o; }
  const sch = { loc: SCHOOL as Loc };
  const t = (a: Loc, b: Loc) => travel(a, b);
  let dTravel = (prev ? t(prev.loc, x.loc) : t(sch.loc, x.loc)) + (next ? t(x.loc, next.loc) : t(x.loc, sch.loc));
  dTravel -= prev && next ? t(prev.loc, next.loc) : prev ? t(prev.loc, sch.loc) : next ? t(sch.loc, next.loc) : 0;
  let dIdle = (prev ? idleOf(ctx, prev, x) : 0) + (next ? idleOf(ctx, x, next) : 0) - (prev && next ? idleOf(ctx, prev, next) : 0);
  const load = list.length;
  return {
    travel: -w.travel * dTravel / 30, idle: -w.idle * dIdle / 60, balance: -w.utilization * (2 * load + 1) / 20,
    operating: -w.operating * ((load === 0 ? 1 : 0) + (vehListEmpty ? 0.5 : 0)), travelMin: dTravel, idleMin: dIdle, load,
  };
}
export const servedWeight = (ctx: Ctx, L: Lrn, consent: boolean) => (1 + ctx.pw.priority * L.prio.score) * (consent ? 0.5 : 1);

export interface Option { I: Instr; V: Veh; start: number; t: Terms }
export function scoreOption(ctx: Ctx, st: State, L: Lrn, I: Instr, V: Veh, start: number): Option {
  const lt = localTerms(ctx, L, I, V, start);
  const ct = contextTerms(ctx, st.byI.get(I.id) ?? [], L, start, !(st.byV.get(V.id)?.length));
  const soft = lt.margin + lt.continuity + lt.vfit + lt.pref + lt.stability + ct.travel + ct.idle + ct.balance + ct.operating;
  return { I, V, start, t: { margin: lt.margin, continuity: lt.continuity, vfit: lt.vfit, pref: lt.pref, stability: lt.stability, travel: ct.travel, idle: ct.idle, balance: ct.balance, operating: ct.operating, soft, consent: lt.consent,
    raw: { ...lt.raw, travelMin: ct.travelMin, idleMin: ct.idleMin, load: ct.load } } };
}

/** Enumerate every feasible (instructor, vehicle, start) for a learner; hard constraints (and learner availability) enforced. */
export function scan(ctx: Ctx, st: State, L: Lrn, cb: (o: Option) => void, o: { strictGender?: boolean; ignore?: Item; includeOverride?: boolean } = {}) {
  const eI = eligibleInstructors(ctx, L).filter(i => !(o.strictGender && L.prefGender && i.gender !== L.prefGender)), eV = eligibleVehicles(ctx, L);
  if (!ctx.open || !eI.length || !eV.length) return;
  const lo = Math.ceil(Math.max(ctx.openMin, ctx.notBefore, L.availFrom) / STEP) * STEP, hi = Math.min(ctx.closeMin, L.availTo) - L.minutes;
  if (!L.availDays.includes(ctx.dow)) return;
  for (let s = lo; s <= hi; s += STEP) {
    const base: Violation[] = []; checkBase(ctx, st, L, s, base, o.ignore);
    if (base.some(v => v.severity === 'hard' || !o.includeOverride)) continue;
    for (const I of eI) {
      const iv: Violation[] = []; checkInstructor(ctx, st, L, I, s, iv, o.ignore);
      if (iv.length) continue;
      for (const V of eV) { const vv: Violation[] = []; checkVehicle(ctx, st, L, V, s, vv, o.ignore); if (!vv.length) cb(scoreOption(ctx, st, L, I, V, s)); }
    }
  }
}
// ties go to the less used car first, so the whole fleet wears evenly, then to the earliest time, then to the lowest ids
const better = (a: Option | null, b: Option) => {
  if (!a) return true;
  if (Math.abs(b.t.soft - a.t.soft) > 1e-9) return b.t.soft > a.t.soft;
  const la = a.V.load ?? 0, lb = b.V.load ?? 0; if (lb !== la) return lb < la;
  if (b.start !== a.start) return b.start < a.start;
  if (b.I.id !== a.I.id) return b.I.id < a.I.id;
  return b.V.id < a.V.id;
};
export function bestOption(ctx: Ctx, st: State, L: Lrn, ignore?: Item): Option | null {
  let best: Option | null = null;
  scan(ctx, st, L, o => { if (better(best, o)) best = o; }, { strictGender: true, ignore });
  if (!best && L.prefGender) scan(ctx, st, L, o => { if (better(best, o)) best = o; }, { ignore });   // relax: woman preferred but impossible -> consent needed
  return best;
}

export const itemFromOption = (L: Lrn, o: Option): Item => ({ key: `L${L.id}`, learnerId: L.id, name: L.name, instructorId: o.I.id, vehicleId: o.V.id, start: o.start, end: o.start + L.minutes, loc: L.loc, fixed: false, consent: o.t.consent });

/** Global objective of a schedule (explicit, non-incremental). */
export function objective(ctx: Ctx, st: State) {
  const w = ctx.ow; let served = 0, soft = 0, travelTotal = 0, idleTotal = 0, travelNew = 0;
  const parts = { margin: 0, continuity: 0, vfit: 0, pref: 0, stability: 0, travel: 0, idle: 0, balance: 0, operating: 0 };
  for (const it of st.proposed()) {
    const L = ctx.lrn.get(it.learnerId)!, I = ctx.instr.get(it.instructorId)!, V = ctx.veh.get(it.vehicleId!)!; const lt = localTerms(ctx, L, I, V, it.start);
    served += servedWeight(ctx, L, lt.consent);
    for (const k of ['margin', 'continuity', 'vfit', 'pref', 'stability'] as const) parts[k] += lt[k];
  }
  let vehUsedNew = 0;
  for (const [vid, list] of st.byV) if (list.some(i => !i.fixed) && !list.some(i => i.fixed)) vehUsedNew++;
  for (const list of st.byI.values()) {
    if (!list.length) continue;
    let tr = travel(SCHOOL, list[0].loc) + travel(list[list.length - 1].loc, SCHOOL), idle = 0;
    for (let k = 0; k + 1 < list.length; k++) { tr += travel(list[k].loc, list[k + 1].loc); idle += idleOf(ctx, list[k], list[k + 1]); }
    travelTotal += tr; idleTotal += idle;
    if (list.some(i => !i.fixed)) { parts.travel -= w.travel * tr / 30; parts.idle -= w.idle * idle / 60; }
    parts.balance -= w.utilization * list.length ** 2 / 20;
    if (list.some(i => !i.fixed) && !list.some(i => i.fixed)) parts.operating -= w.operating;
  }
  parts.operating -= w.operating * 0.5 * vehUsedNew;
  soft = Object.values(parts).reduce((s, x) => s + x, 0);
  return { served, soft, parts, travelTotal, idleTotal };
}
const beats = (a: { served: number; soft: number }, b: { served: number; soft: number }) => a.served > b.served + 1e-9 || (Math.abs(a.served - b.served) <= 1e-9 && a.soft > b.soft + 1e-6);

// ---------- generator: greedy by priority + local search ----------
export interface GenResult { state: State; unserved: Lrn[]; iterations: number; ms: number; greedyObjective: { served: number; soft: number }; finalObjective: ReturnType<typeof objective> }
export function generateSchedule(ctx: Ctx, candidates: Lrn[], fixed: Item[], opts: { deadlineMs?: number; maxLessons?: number } = {}): GenResult {
  const t0 = Date.now(), deadline = t0 + (opts.deadlineMs ?? 2200);
  const st = new State(); fixed.forEach(i => st.add(i));
  const sorted = [...candidates].sort((a, b) => b.prio.score - a.prio.score || a.id - b.id);
  const placed = new Map<number, Item>(); let unserved: Lrn[] = [];
  for (const L of sorted) {
    if (opts.maxLessons != null && placed.size >= opts.maxLessons) { unserved.push(L); continue; }
    const o = bestOption(ctx, st, L);
    if (!o) { unserved.push(L); continue; }
    const it = itemFromOption(L, o); st.add(it); placed.set(L.id, it);
  }
  const greedyObjective = objective(ctx, st); let iterations = 0;
  const timeLeft = () => Date.now() < deadline;
  // (a) relocate: remove one lesson, re-insert at its best option; accept if the soft score strictly improves
  for (let pass = 0; pass < 3 && timeLeft(); pass++) {
    let changed = false;
    for (const L of [...sorted].reverse()) {
      const it = placed.get(L.id); if (!it || it.locked || !timeLeft()) continue;
      iterations++; st.remove(it);
      const cur = scoreOption(ctx, st, L, ctx.instr.get(it.instructorId)!, ctx.veh.get(it.vehicleId!)!, it.start);
      const o = bestOption(ctx, st, L);
      if (o && !(o.I.id === it.instructorId && o.V.id === it.vehicleId && o.start === it.start) && o.t.soft > cur.t.soft + 1e-6 && servedWeight(ctx, L, o.t.consent) >= servedWeight(ctx, L, cur.t.consent) - 1e-9) {
        const n = itemFromOption(L, o); st.add(n); placed.set(L.id, n); changed = true;
      } else st.add(it);
    }
    // (b) serve the unserved: direct insert, else eject one lower-weight lesson and re-home it
    const still: Lrn[] = [];
    for (const U of unserved) {
      if (!timeLeft() || (opts.maxLessons != null && placed.size >= opts.maxLessons)) { still.push(U); continue; }
      let o = bestOption(ctx, st, U);
      if (o) { const n = itemFromOption(U, o); st.add(n); placed.set(U.id, n); changed = true; continue; }
      const before = objective(ctx, st); let done = false; let tries = 0;
      const victims = [...placed.values()].filter(v => !v.locked && ctx.lrn.get(v.learnerId)!.prio.score < U.prio.score && eligibleInstructors(ctx, U).some(i => i.id === v.instructorId))
        .sort((a, b) => ctx.lrn.get(a.learnerId)!.prio.score - ctx.lrn.get(b.learnerId)!.prio.score);
      for (const v of victims) {
        if (done || tries >= 14 || !timeLeft()) break; tries++; iterations++;
        const VL = ctx.lrn.get(v.learnerId)!; st.remove(v);
        const ou = bestOption(ctx, st, U);
        if (!ou) { st.add(v); continue; }
        const nu = itemFromOption(U, ou); st.add(nu);
        const ov = bestOption(ctx, st, VL);
        let nv: Item | null = null; if (ov) { nv = itemFromOption(VL, ov); st.add(nv); }
        if (beats(objective(ctx, st), before)) { placed.set(U.id, nu); if (nv) placed.set(VL.id, nv); else { placed.delete(VL.id); still.push(VL); } done = true; changed = true; }
        else { if (nv) st.remove(nv); st.remove(nu); st.add(v); }
      }
      if (!done) still.push(U);
    }
    unserved = still;
    if (!changed) break;
  }
  return { state: st, unserved, iterations, ms: Date.now() - t0, greedyObjective: { served: greedyObjective.served, soft: greedyObjective.soft }, finalObjective: objective(ctx, st) };
}

// ---------- explanations ----------
const money = (n: number) => 'Rs ' + Math.round(n);
const TERM_PHRASE: Record<string, (c: Option, a: Option) => string> = {
  continuity: () => 'less continuity with the learner\'s usual instructor', vfit: () => 'weaker vehicle fit for the learner\'s stage', pref: () => 'weaker match to the learner\'s preferences',
  stability: () => 'further from the learner\'s usual time of day', margin: (c, a) => `lower margin (${money(a.t.raw.marginInr - c.t.raw.marginInr)} vs chosen)`,
  travel: (c, a) => `${Math.round(a.t.raw.travelMin - c.t.raw.travelMin)} min more travel`, idle: (c, a) => `${Math.round(a.t.raw.idleMin - c.t.raw.idleMin)} min more idle time`,
  balance: () => 'would overload an already busy instructor', operating: () => 'would open an extra instructor/vehicle for the day',
};
const TERMS = ['continuity', 'vfit', 'pref', 'stability', 'margin', 'travel', 'idle', 'balance', 'operating'] as const;
function lostBecause(chosen: Option, alt: Option) {
  const diffs = TERMS.map(k => ({ k, d: (chosen.t as any)[k] - (alt.t as any)[k] })).filter(x => x.d > 0.02).sort((a, b) => b.d - a.d).slice(0, 2);
  return diffs.length ? diffs.map(x => TERM_PHRASE[x.k](chosen, alt)).join('; ') : 'equal on every factor, lost the tie-break (earlier time / lower id)';
}
export interface Explanation { reasons: string[]; alternatives: any[]; score: any }
export function explain(ctx: Ctx, st: State, it: Item, rank: number, total: number): Explanation {
  const L = ctx.lrn.get(it.learnerId)!, I = ctx.instr.get(it.instructorId)!, V = ctx.veh.get(it.vehicleId!)!;
  st.remove(it);
  const chosen = scoreOption(ctx, st, L, I, V, it.start);
  const alts: Option[] = [];
  scan(ctx, st, L, o => alts.push(o), { includeOverride: false });
  st.add(it);
  const bestBy = (f: (o: Option) => string, filter: (o: Option) => boolean) => { const m = new Map<string, Option>(); for (const o of alts) if (filter(o)) { const k = f(o); const c = m.get(k); if (!c || o.t.soft > c.t.soft) m.set(k, o); } return [...m.values()].sort((a, b) => b.t.soft - a.t.soft); };
  const picked: { o: Option; kind: string }[] = [];
  for (const o of bestBy(o => 'i' + o.I.id, o => o.I.id !== I.id).slice(0, 2)) picked.push({ o, kind: 'other instructor' });
  const sameTime = bestBy(o => 't' + o.start, o => o.I.id === I.id && o.start !== it.start)[0]; if (sameTime) picked.push({ o: sameTime, kind: 'other time' });
  const sameVeh = bestBy(o => 'v' + o.V.id, o => o.I.id === I.id && o.start === it.start && o.V.id !== V.id)[0]; if (sameVeh) picked.push({ o: sameVeh, kind: 'other vehicle' });
  const alternatives = picked.map(({ o, kind }) => ({ kind, instructor: o.I.name, instructor_id: o.I.id, vehicle: o.V.label, vehicle_id: o.V.id, time: hm(o.start), score: +o.t.soft.toFixed(3), delta: +(o.t.soft - chosen.t.soft).toFixed(3), lost_because: lostBecause(chosen, o) }));
  const r = chosen.t.raw, reasons: string[] = [];
  reasons.push(`Learner: ranked #${rank} of ${total} needing lessons. ${L.prio.explanation}`);
  const why: string[] = [];
  if (r.instrMatch) why.push('the learner\'s preferred instructor');
  if (L.prefGender) why.push(r.genderMatch ? `a ${L.prefGender === 'F' ? 'woman' : 'man'} instructor as requested` : '');
  if (L.histInstr.length && r.contShare > 0) why.push(`continuity: taught ${Math.round(r.contShare * L.histInstr.length)} of the last ${L.histInstr.length} lessons`);
  else if (!L.histInstr.length && L.primaryInstructor === I.id) why.push('their assigned primary instructor');
  if (!why.filter(Boolean).length) why.push(`best overall fit (margin ${money(r.marginInr)}, ${r.travelMin >= 0 ? '+' : ''}${Math.round(r.travelMin)} min travel, already ${r.load} lesson${r.load === 1 ? '' : 's'} that day)`);
  reasons.push(`Instructor ${I.name}: ${why.filter(Boolean).join('; ')}.`);
  if (chosen.t.consent) reasons.push(`Consent needed: ${L.name} prefers a ${L.prefGender === 'F' ? 'woman' : 'man'} instructor but none is feasible at a workable time. Not booked until the learner agrees.`);
  const vfitTxt = r.stage === 'beginner' ? `beginner (${L.done} lessons done) so a familiar vehicle is preferred; ${V.label} was used in ${Math.round(r.vfitShare * 100)}% of the last 3 lessons`
    : r.stage === 'intermediate' ? `intermediate (${L.done} lessons) so gradual variety; ${V.label} was ${Math.round(r.vfitShare * 100)}% of recent lessons` : `advanced (${L.done} lessons) so diverse vehicles are preferred; ${V.label} was ${Math.round(r.vfitShare * 100)}% of recent lessons`;
  reasons.push(`Vehicle ${V.label} (${V.transmission}${L.needTrans ? ', matches required transmission' : ''}): ${L.histVeh.length ? vfitTxt : 'no history yet, any suitable vehicle'}.`);
  const nb = (st.byI.get(I.id) ?? []).filter(o => o !== it);
  const prev = [...nb].filter(o => o.end <= it.start).pop();
  reasons.push(`Time ${hm(it.start)}-${hm(it.end)}: inside ${hm(L.availFrom)}-${hm(L.availTo)} availability${L.usualMin != null ? `, ${Math.round(r.usualGapMin! )} min from the learner's usual time` : ''}${prev ? `; ${travel(prev.loc, L.loc)} min travel from the previous pickup plus ${ctx.buffer} min buffer` : '; first lesson of ' + I.name + '\'s day'}.`);
  reasons.push(`Margin ${money(r.marginInr)} per lesson after instructor wage and running cost.`);
  return { reasons, alternatives, score: { total: +chosen.t.soft.toFixed(3), margin: +chosen.t.margin.toFixed(3), continuity: +chosen.t.continuity.toFixed(3), vehicle_fit: +chosen.t.vfit.toFixed(3), preference: +chosen.t.pref.toFixed(3), stability: +chosen.t.stability.toFixed(3), travel: +chosen.t.travel.toFixed(3), idle: +chosen.t.idle.toFixed(3), balance: +chosen.t.balance.toFixed(3), operating: +chosen.t.operating.toFixed(3), served_weight: +servedWeight(ctx, L, chosen.t.consent).toFixed(3), raw: r } };
}

/** Why was a learner not served? Walk the constraint funnel and name the first stage that empties it. */
export function diagnose(ctx: Ctx, st: State, L: Lrn): { code: string; text: string } {
  if (!ctx.open) return { code: 'closed', text: 'School is closed on this day' };
  if (L.remaining <= 0) return { code: 'no_balance', text: 'No lessons left in the course (extra lessons are booked manually)' };
  if (!L.availDays.includes(ctx.dow)) return { code: 'learner_unavailable', text: 'Learner is not available on this weekday' };
  const eI = eligibleInstructors(ctx, L);
  if (!eI.length) {
    const P = L.primaryInstructor ? ctx.instr.get(L.primaryInstructor) : null;
    if (P) {
      const why = !P.active ? 'is no longer active' : P.onLeave ? 'is on leave' : !worksOn(ctx, P) ? 'does not work on this weekday (and has not marked this date as free)' : !P.quals.includes(L.vtype) ? `is not qualified for ${L.vtype} lessons` : P.cal && !P.calSlots ? 'has not marked this day as free on their calendar' : 'is not available';
      return { code: 'instructor_unavailable', text: `${L.name} keeps the same instructor for the whole course, and ${P.name} ${why}. Pick another day, or change the instructor on the learner's profile.` };
    }
    return { code: 'no_instructor', text: `No ${L.vtype}-qualified instructor on duty (leave, day off or qualification)` };
  }
  const eV = eligibleVehicles(ctx, L); if (!eV.length) return { code: 'no_vehicle', text: `No available ${L.needTrans ?? ''} ${L.vtype} (maintenance or transmission mismatch)`.replace('  ', ' ') };
  const overlapShift = eI.some(i => { const [a, b] = SHIFTS[i.shift]; return Math.max(a * 60, L.availFrom, ctx.openMin, ctx.notBefore) + L.minutes <= Math.min(b * 60, L.availTo, ctx.closeMin); });
  if (!overlapShift) return { code: 'window_shift', text: `Learner's window ${hm(L.availFrom)}-${hm(L.availTo)} does not overlap any eligible instructor's shift` };
  const tally: Record<string, number> = {}; let combos = 0;
  const lo = Math.ceil(Math.max(ctx.openMin, ctx.notBefore, L.availFrom) / STEP) * STEP, hi = Math.min(ctx.closeMin, L.availTo) - L.minutes;
  for (let s = lo; s <= hi; s += STEP) for (const I of eI) {
    combos++;
    const v: Violation[] = []; checkBase(ctx, st, L, s, v); checkInstructor(ctx, st, L, I, s, v);
    if (!v.length) { if (!eV.some(V => { const x: Violation[] = []; checkVehicle(ctx, st, L, V, s, x); return !x.length; })) tally.no_vehicle_free = (tally.no_vehicle_free ?? 0) + 1; continue; }
    const first = v.find(x => x.code.endsWith('_overlap')) ?? v.find(x => x.code.endsWith('_travel')) ?? v[0]; tally[first.code] = (tally[first.code] ?? 0) + 1;
  }
  const label: Record<string, string> = { one_instructor: 'not the learner\'s own instructor', instructor_calendar: 'instructor not free at that time on their calendar', instructor_overlap: 'instructor already booked', instructor_travel: 'cannot reach the pickup in time (travel + buffer)', vehicle_travel: 'vehicle cannot reach the pickup in time', no_vehicle_free: 'no suitable vehicle free', break_rule: 'would break the instructor break rule', shift: 'outside instructor shift', learner_overlap: 'learner already has a lesson', availability: 'outside learner availability', window: 'outside operating hours', past: 'in the past' };
  const parts = Object.entries(tally).sort((a, b) => b[1] - a[1]).slice(0, 3).map(([k, n]) => `${n} ${label[k] ?? k}`);
  const gender = L.prefGender ? `; a ${L.prefGender === 'F' ? 'woman' : 'man'} instructor was requested` : '';
  return { code: 'capacity', text: `No fit ${L.availSlots ? 'in the times the learner marked' : `in ${hm(L.availFrom)}-${hm(L.availTo)}`}: of ${combos} instructor/time combinations, ${parts.join(', ') || 'none free'}${gender}` };
}