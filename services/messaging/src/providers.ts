export interface ProviderSendResult {
  mode: 'real' | 'mock';
  status: string;
  providerRef?: string;
}

export async function sendWhatsApp(to: string, body: string): Promise<ProviderSendResult> {
  const token = process.env.WHATSAPP_TOKEN;
  const phoneNumberId = process.env.WHATSAPP_PHONE_NUMBER_ID;
  if (!token || !phoneNumberId) {
    return { mode: 'mock', status: 'sent_mock' };
  }
  const res = await fetch(`https://graph.facebook.com/v20.0/${phoneNumberId}/messages`, {
    method: 'POST',
    headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
    body: JSON.stringify({ messaging_product: 'whatsapp', to, type: 'text', text: { body } })
  });
  const json = (await res.json()) as { messages?: Array<{ id: string }>; error?: { message: string } };
  if (!res.ok) throw new Error(`whatsapp ${res.status}: ${json.error?.message ?? 'unknown'}`);
  return { mode: 'real', status: 'sent', providerRef: json.messages?.[0]?.id };
}

export async function sendTwilioSms(to: string, body: string): Promise<ProviderSendResult> {
  const sid = process.env.TWILIO_ACCOUNT_SID;
  const authToken = process.env.TWILIO_AUTH_TOKEN;
  const from = process.env.TWILIO_FROM;
  if (!sid || !authToken || !from) {
    return { mode: 'mock', status: 'sent_mock' };
  }
  const form = new URLSearchParams({ To: to, From: from, Body: body });
  const res = await fetch(`https://api.twilio.com/2010-04-01/Accounts/${sid}/Messages.json`, {
    method: 'POST',
    headers: {
      authorization: `Basic ${Buffer.from(`${sid}:${authToken}`).toString('base64')}`,
      'content-type': 'application/x-www-form-urlencoded'
    },
    body: form
  });
  const json = (await res.json()) as { sid?: string; message?: string };
  if (!res.ok) throw new Error(`twilio ${res.status}: ${json.message ?? 'unknown'}`);
  return { mode: 'real', status: 'sent', providerRef: json.sid };
}
