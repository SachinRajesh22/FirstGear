// WhatsApp provider abstraction. Default = simulator (messages only stored in DB; the UI acts as the student's phone).
// To go live: set COMMS_PROVIDER=cloud + WHATSAPP_TOKEN + WHATSAPP_PHONE_ID, point Meta's webhook at POST /api/comms/webhook.
export interface SendResult { providerMsgId: string; status: 'sent' | 'delivered' | 'failed'; error?: string }
export interface InboundMsg { from: string; text: string; providerMsgId?: string }
export interface StatusUpdate { providerMsgId: string; status: 'sent' | 'delivered' | 'read' | 'failed' }
export interface WhatsAppProvider {
  name: string;
  send(to: string, body: string, opts: { template: string; templateName: string; vars: Record<string, any> }): Promise<SendResult>;
  /** Normalise any inbound webhook body (provider shape or the simple {from,text} shape) into messages + status updates. */
  parseWebhook(body: any): { messages: InboundMsg[]; statuses: StatusUpdate[] };
}

/** Understands both the simple simulator payload and the WhatsApp Business Cloud API envelope. */
export function parseAnyWebhook(body: any): { messages: InboundMsg[]; statuses: StatusUpdate[] } {
  const messages: InboundMsg[] = [], statuses: StatusUpdate[] = [];
  if (body?.entry) {
    for (const e of body.entry) for (const ch of e.changes ?? []) {
      const v = ch.value ?? {};
      for (const m of v.messages ?? []) {
        const text = m.text?.body ?? m.button?.text ?? m.interactive?.button_reply?.title ?? m.interactive?.list_reply?.title ?? '';
        messages.push({ from: m.from, text, providerMsgId: m.id });
      }
      for (const s of v.statuses ?? []) statuses.push({ providerMsgId: s.id, status: s.status });
    }
  } else if (body?.from && (body?.text ?? body?.body) != null) {
    const text = typeof body.text === 'object' ? body.text.body : (body.text ?? body.body);
    messages.push({ from: String(body.from), text: String(text), providerMsgId: body.id });
  }
  return { messages, statuses };
}

let seq = 0;
export const simulator: WhatsAppProvider = {
  name: 'simulator',
  async send() { return { providerMsgId: `sim_${Date.now().toString(36)}_${++seq}`, status: 'delivered' }; },
  parseWebhook: parseAnyWebhook,
};

export const cloudApi: WhatsAppProvider = {
  name: 'cloud',
  async send(to, body, opts) {
    const token = process.env.WHATSAPP_TOKEN, phoneId = process.env.WHATSAPP_PHONE_ID;
    if (!token || !phoneId) return { providerMsgId: '', status: 'failed', error: 'WHATSAPP_TOKEN / WHATSAPP_PHONE_ID not set' };
    // Inside the 24h customer-service window free text works; outside it Meta requires an approved template (opts.templateName + vars).
    const payload = { messaging_product: 'whatsapp', to: to.replace(/\D/g, '').replace(/^(\d{10})$/, '91$1'), type: 'text', text: { body } };
    const r = await fetch(`https://graph.facebook.com/v19.0/${phoneId}/messages`, { method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }, body: JSON.stringify(payload) });
    const j: any = await r.json().catch(() => ({}));
    return r.ok ? { providerMsgId: j.messages?.[0]?.id ?? '', status: 'sent' } : { providerMsgId: '', status: 'failed', error: j.error?.message ?? `HTTP ${r.status}` };
  },
  parseWebhook: parseAnyWebhook,
};
export const getProvider = (): WhatsAppProvider => (process.env.COMMS_PROVIDER === 'cloud' ? cloudApi : simulator);
