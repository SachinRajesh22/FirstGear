// Pure helpers: reply intent parsing + message templates. No DB, unit-testable.
export type Intent = 'YES' | 'NO' | 'DIFFERENT_TIME' | 'DIFFERENT_DATE' | 'UNKNOWN';
export interface Parsed { intent: Intent; time?: string; date?: string; choice?: number }

const YES = ['yes', 'y', 'yep', 'yeah', 'yup', 'ok', 'okay', 'k', 'sure', 'confirm', 'confirmed', 'accept', 'done', 'haan', 'haa', 'han', 'ha', 'hanji', 'haanji', 'ji', 'theek', 'thik', 'tik', 'sahi', 'zaroor', 'bilkul', 'fine', 'agreed'];
const NO = ['no', 'n', 'nope', 'nahi', 'nahin', 'nai', 'na', 'cant', 'cannot', 'busy', 'decline', 'reject', 'skip', 'unavailable', 'pass', 'mat', 'not'];
const DAYS = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'];
const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
const pad = (n: number) => String(n).padStart(2, '0');
const addDaysYmd = (ymd: string, n: number) => { const d = new Date(ymd + 'T00:00:00Z'); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
const ist = (d: Date) => new Date(d.getTime() + 5.5 * 3600e3).toISOString().slice(0, 10);

/** "5pm", "5:30 pm", "17:00", "at 5", "5 baje" -> "HH:MM" (24h). Bare 1-6 is read as pm, 7-11 as am (driving school hours). */
export function parseTime(text: string): string | undefined {
  const t = text.toLowerCase();
  let m = t.match(/\b(\d{1,2})(?::|\.)(\d{2})\s*(am|pm|a\.m\.|p\.m\.)?/);
  if (m) { let h = +m[1]; const min = +m[2]; const ap = m[3]?.[0]; if (ap === 'p' && h < 12) h += 12; if (ap === 'a' && h === 12) h = 0; if (h < 24 && min < 60) return `${pad(h)}:${pad(min)}`; }
  m = t.match(/\b(\d{1,2})\s*(am|pm|a\.m\.|p\.m\.)/);
  if (m) { let h = +m[1]; const ap = m[2][0]; if (h > 12 || h < 1) return undefined; if (ap === 'p' && h < 12) h += 12; if (ap === 'a' && h === 12) h = 0; return `${pad(h)}:00`; }
  m = t.match(/\b(?:at|around|by|after|before)\s+(\d{1,2})\b/) ?? t.match(/\b(\d{1,2})\s*(?:baje|bje)\b/);
  if (m) { let h = +m[1]; if (h < 1 || h > 12) return h <= 23 && h >= 6 ? `${pad(h)}:00` : undefined; if (h <= 6) h += 12; return `${pad(h)}:00`; }
  if (/\bmorning\b|\bsubah\b/.test(t)) return '07:00';
  if (/\bevening\b|\bshaam\b/.test(t)) return '17:00';
  if (/\bafternoon\b|\bdopahar\b/.test(t)) return '15:00';
  return undefined;
}

export function parseDate(text: string, now = new Date()): string | undefined {
  const t = text.toLowerCase(); const today = ist(now);
  if (/\bday after tomorrow\b|\bparso\b|\bparson\b/.test(t)) return addDaysYmd(today, 2);
  if (/\btomorrow\b|\btmrw\b|\btmr\b|\bkal\b/.test(t)) return addDaysYmd(today, 1);
  if (/\btoday\b|\baaj\b/.test(t)) return today;
  for (let i = 0; i < 7; i++) if (new RegExp(`\\b(next\\s+)?${DAYS[i].slice(0, 3)}(${DAYS[i].slice(3)})?\\b`).test(t)) {
    const cur = new Date(today + 'T00:00:00Z').getUTCDay(); let diff = (i - cur + 7) % 7; if (diff === 0) diff = 7; return addDaysYmd(today, diff);
  }
  let m = t.match(/\b(\d{1,2})(?:st|nd|rd|th)?\s*(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\b/);
  let day = 0, mon = -1;
  if (m) { day = +m[1]; mon = MONTHS.indexOf(m[2]); }
  else if ((m = t.match(/\b(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\s+(\d{1,2})\b/))) { mon = MONTHS.indexOf(m[1]); day = +m[2]; }
  else if ((m = t.match(/\b(\d{1,2})[\/-](\d{1,2})\b/))) { day = +m[1]; mon = +m[2] - 1; }
  if (mon >= 0 && day >= 1 && day <= 31 && mon < 12) {
    let y = +today.slice(0, 4); let c = `${y}-${pad(mon + 1)}-${pad(day)}`; if (c < today) c = `${y + 1}-${pad(mon + 1)}-${pad(day)}`; return c;
  }
  return undefined;
}

export function parseIntent(raw: string, now = new Date()): Parsed {
  const text = (raw ?? '').trim();
  const t = text.toLowerCase().replace(/[’']/g, '').replace(/[^\p{L}\p{N}:.\s\/-]/gu, ' ').replace(/\s+/g, ' ').trim();
  if (!t) return { intent: 'UNKNOWN' };
  if (/^[1-5]$/.test(t)) return { intent: 'UNKNOWN', choice: +t };         // picking a numbered alternative
  const date = parseDate(t, now), time = parseTime(t);
  const words = t.split(' ');
  const hasNo = words.some(w => NO.includes(w)) && !/\bnot\s+(sure|bad)\b/.test(t) || /\bcan ?not\b|\bnahi\b/.test(t);
  const hasYes = words.some(w => YES.includes(w)) || /👍|✅/.test(raw);
  const wantsOther = /\b(different|another|other|reschedule|change|shift|move|postpone|later|earlier|alternate|alternative)\b/.test(t);
  if (date) return { intent: 'DIFFERENT_DATE', date, time };
  if (time) return { intent: 'DIFFERENT_TIME', time };
  if (wantsOther) return { intent: /\b(date|day)\b/.test(t) ? 'DIFFERENT_DATE' : 'DIFFERENT_TIME' };
  if (hasNo && !(hasYes && !/^(no|nahi|nope)\b/.test(t))) return { intent: 'NO' };
  if (hasYes) return { intent: 'YES' };
  return { intent: 'UNKNOWN' };
}

// ---- templates (what a WhatsApp Business account would register as approved templates) ----
export interface Template { name: string; body: string }
export const TEMPLATES: Record<string, Template> = {
  confirmation: { name: 'lesson_availability_request', body: 'Hi {{name}}, are you available for your {{course}} driving lesson on {{date}} from {{start}} to {{end}}?\nPickup: {{pickup}}.\nReply YES to confirm, NO to decline, or tell us a time that suits you (e.g. "5pm"). Please reply by {{deadline}}.\n(Haan / Nahi bhi chalega.) Your slot is locked only after we confirm the instructor and car.' },
  reminder: { name: 'lesson_availability_reminder', body: 'Reminder: we are still waiting for your reply about the lesson on {{date}}, {{start}}-{{end}}. Reply YES or NO by {{deadline}} or we will offer the slot to someone else.' },
  slot_offer: { name: 'vacant_slot_offer', body: 'Good news {{name}}! A slot just opened up: {{date}}, {{start}}-{{end}} with {{instructor}}. Pickup: {{pickup}}.{{extra}}\nReply YES to grab it, NO to pass. This offer is held for you until {{deadline}}.' },
  alternative: { name: 'lesson_alternative_slots', body: '{{lead}}\n{{options}}\nReply 1, 2 or 3 to choose, or send another time/date. Reply NO to skip.' },
  expired: { name: 'lesson_request_expired', body: 'We did not hear back about the lesson on {{date}}, {{start}}-{{end}}, so we have released the slot. Message us any time to book another one.' },
  booked: { name: 'lesson_booked', body: 'Confirmed! Your lesson is booked: {{date}}, {{start}}-{{end}} with {{instructor}} in {{vehicle}}. Pickup: {{pickup}}. See you there!' },
  slot_taken: { name: 'lesson_slot_taken', body: 'Sorry {{name}}, that slot was just taken by someone else.' },
  declined: { name: 'lesson_declined_ack', body: 'No problem, we have released that slot. Message us whenever you want to book another lesson.' },
  offer_closed: { name: 'vacant_slot_closed', body: 'Thanks {{name}}. That slot is no longer available. We will message you if another one opens up.' },
  help: { name: 'lesson_help', body: 'Sorry, I did not understand that. Reply YES to confirm, NO to decline, or send a time like "5pm" or a day like "tomorrow".' },
  no_context: { name: 'lesson_no_context', body: 'Thanks for your message. There is no lesson waiting for your reply right now. Our team will get back to you shortly.' },
  staff_text: { name: 'free_text', body: '{{text}}' },
};
export const fill = (tpl: string, vars: Record<string, any>) => tpl.replace(/\{\{(\w+)\}\}/g, (_m, k) => String(vars[k] ?? ''));

