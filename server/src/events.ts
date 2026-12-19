import { EventEmitter } from 'node:events';
import { q } from './db.js';
export const bus = new EventEmitter(); bus.setMaxListeners(200);
export const emit = (type: string, data: any = {}) => bus.emit('evt', { type, data, at: new Date().toISOString() });
export async function notify(learnerId: number | null, message: string, kind = 'info', channel = 'sms', role?: string) {
  await q('INSERT INTO notifications(to_learner_id,to_role,channel,message,kind) VALUES($1,$2,$3,$4,$5)', [learnerId, role ?? null, channel, message, kind]);
  emit('notification', { learnerId, role, message, kind });
}
export const audit = (actor: string, action: string, entity: string, id: number | null, detail: any = {}) =>
  q('INSERT INTO audit_log(actor,action,entity,entity_id,detail) VALUES($1,$2,$3,$4,$5)', [actor, action, entity, id, detail]);
