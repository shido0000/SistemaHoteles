import { useCallback, useEffect, useState } from 'react';
import { api } from '../api';
import { t } from '../i18n';

interface Segment {
  id: string;
  name: string;
  description: string | null;
}

interface Campaign {
  id: string;
  name: string;
  status: string;
  channel: string;
  recipients?: number;
}

export function Marketing({ hotelId }: { hotelId: string }) {
  const [segments, setSegments] = useState<Segment[]>([]);
  const [campaigns, setCampaigns] = useState<Campaign[]>([]);
  const [nps, setNps] = useState<{ nps: number | null; responses: number } | null>(null);
  const [segmentName, setSegmentName] = useState('');
  const [campaignName, setCampaignName] = useState('');
  const [campaignBody, setCampaignBody] = useState('Hola {{guestFirstName}}, tenemos una oferta especial para ti.');
  const [segmentId, setSegmentId] = useState('');
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    if (!hotelId) return;
    try {
      const [seg, camps, npsData] = await Promise.all([
        api<Segment[]>(`/v1/crm/hotels/${hotelId}/segments`),
        api<Campaign[]>(`/v1/crm/hotels/${hotelId}/campaigns`),
        api<{ nps: number | null; responses: number }>(`/v1/crm/hotels/${hotelId}/nps`)
      ]);
      setSegments(seg);
      setCampaigns(camps);
      setNps(npsData);
    } catch (err) {
      setError((err as Error).message);
    }
  }, [hotelId]);

  useEffect(() => {
    load();
  }, [load]);

  async function createSegment() {
    try {
      await api(`/v1/crm/hotels/${hotelId}/segments`, {
        method: 'POST',
        body: JSON.stringify({ name: segmentName, description: 'Creado desde el panel' })
      });
      setSegmentName('');
      await load();
    } catch (err) {
      setError((err as Error).message);
    }
  }

  async function createCampaign() {
    try {
      await api('/v1/crm/campaigns', {
        method: 'POST',
        body: JSON.stringify({ hotelId, segmentId, name: campaignName, channel: 'email', subject: campaignName, body: campaignBody })
      });
      setCampaignName('');
      setNotice('Campaña creada como borrador');
      await load();
    } catch (err) {
      setError((err as Error).message);
    }
  }

  async function send(campaign: Campaign) {
    try {
      const res = await api<{ recipients: number }>(`/v1/crm/campaigns/${campaign.id}/send`, { method: 'POST' });
      setNotice(`Campaña enviada a ${res.recipients} ${t('recipients')}`);
      await load();
    } catch (err) {
      setError((err as Error).message);
    }
  }

  return (
    <div>
      <h2>{t('marketing')}</h2>
      {nps && (
        <p className="muted">
          {t('nps')}: <strong>{nps.nps ?? '—'}</strong> ({nps.responses} respuestas)
        </p>
      )}
      {notice && <p className="notice">{notice}</p>}
      {error && <p className="error">{error}</p>}

      <section className="folio">
        <h3>{t('segments')}</h3>
        <label>
          {t('name')}
          <input value={segmentName} onChange={(e) => setSegmentName(e.target.value)} />
        </label>
        <button onClick={createSegment} disabled={!segmentName}>
          {t('save')}
        </button>
        <ul>
          {segments.map((s) => (
            <li key={s.id}>
              <button onClick={() => setSegmentId(s.id)}>{s.name}</button>
              {segmentId === s.id && <span className="muted"> ← {t('campaigns')}</span>}
            </li>
          ))}
        </ul>
      </section>

      <section className="folio">
        <h3>{t('campaigns')}</h3>
        <label>
          {t('name')}
          <input value={campaignName} onChange={(e) => setCampaignName(e.target.value)} />
        </label>
        <label>
          Mensaje
          <textarea value={campaignBody} onChange={(e) => setCampaignBody(e.target.value)} rows={3} />
        </label>
        <button onClick={createCampaign} disabled={!campaignName || !segmentId}>
          {t('save')}
        </button>
        <table>
          <thead>
            <tr>
              <th>{t('name')}</th>
              <th>Canal</th>
              <th>{t('status')}</th>
              <th>{t('actions')}</th>
            </tr>
          </thead>
          <tbody>
            {campaigns.map((c) => (
              <tr key={c.id}>
                <td>{c.name}</td>
                <td>{c.channel}</td>
                <td>{c.status}</td>
                <td>{c.status === 'draft' && <button onClick={() => send(c)}>{t('send')}</button>}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </section>
    </div>
  );
}
