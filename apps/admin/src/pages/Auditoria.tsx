import { useCallback, useEffect, useState } from 'react';
import { api } from '../api';
import { t } from '../i18n';

interface Audit {
  business_date: string;
  rooms_sold: number;
  total_rooms: number;
  occupancy_pct: number;
  adr_cents: number;
  revpar_cents: number;
  arrivals: number;
  departures: number;
  no_shows: number;
  no_show_fee_cents: number;
}

interface Report {
  hotelId: string;
  businessDate: string;
  nextBusinessDate: string;
  arrivals: Array<{ code: string; first_name: string | null; last_name: string | null; room_type: string | null }>;
  departures: Array<{ code: string; first_name: string | null; last_name: string | null; balance_cents: number }>;
  noShows: Array<{ code: string }>;
  roomsToClean: Array<{ number: string; status: string }>;
}

export function Auditoria({ hotelId }: { hotelId: string }) {
  const [audits, setAudits] = useState<Audit[]>([]);
  const [report, setReport] = useState<Report | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const load = useCallback(async () => {
    if (!hotelId) return;
    try {
      setAudits(await api<Audit[]>(`/core-pms/hotels/${hotelId}/night-audits?limit=14`));
      setError(null);
    } catch (err) {
      setError((err as Error).message);
    }
  }, [hotelId]);

  useEffect(() => {
    load();
  }, [load]);

  async function runAudit() {
    setError(null);
    setNotice(null);
    try {
      await api(`/core-pms/hotels/${hotelId}/night-audit`, { method: 'POST', body: JSON.stringify({}) });
      setNotice(t('auditRun'));
      await load();
    } catch (err) {
      setError((err as Error).message);
    }
  }

  async function viewReport(date: string) {
    setError(null);
    try {
      setReport(await api<Report>(`/core-pms/hotels/${hotelId}/night-audit/${date}/report`));
    } catch (err) {
      setError((err as Error).message);
    }
  }

  const euros = (cents: number) => (cents / 100).toFixed(2) + ' €';

  return (
    <section>
      <h2>{t('auditoria')}</h2>
      {error && <p className="error">{error}</p>}
      {notice && <p className="notice">{notice}</p>}
      <button onClick={runAudit}>{t('ejecutarAudit')}</button>

      <table>
        <thead>
          <tr>
            <th>{t('fecha')}</th>
            <th>{t('occupancy')}</th>
            <th>{t('adr')}</th>
            <th>{t('revpar')}</th>
            <th>{t('llegadas')}</th>
            <th>{t('salidas')}</th>
            <th>No-shows</th>
            <th>{t('actions')}</th>
          </tr>
        </thead>
        <tbody>
          {audits.map((a) => (
            <tr key={a.business_date}>
              <td>{String(a.business_date).slice(0, 10)}</td>
              <td>{a.occupancy_pct}%</td>
              <td>{euros(a.adr_cents)}</td>
              <td>{euros(a.revpar_cents)}</td>
              <td>{a.arrivals}</td>
              <td>{a.departures}</td>
              <td>{a.no_shows}</td>
              <td>
                <button onClick={() => viewReport(String(a.business_date).slice(0, 10))}>{t('informe')}</button>
              </td>
            </tr>
          ))}
        </tbody>
      </table>

      {report && (
        <div className="section">
          <h3>
            {t('informe')} {report.businessDate}
          </h3>
          <p>
            <strong>{t('llegadas')} ({report.arrivals.length})</strong>
          </p>
          <ul>
            {report.arrivals.map((a) => (
              <li key={a.code}>
                {a.code} — {a.first_name} {a.last_name} ({a.room_type})
              </li>
            ))}
          </ul>
          <p>
            <strong>{t('salidas')} ({report.departures.length})</strong>
          </p>
          <ul>
            {report.departures.map((d) => (
              <li key={d.code}>
                {d.code} — {d.first_name} {d.last_name} ({euros(d.balance_cents)})
              </li>
            ))}
          </ul>
          {report.noShows.length > 0 && (
            <p>
              <strong>No-shows:</strong> {report.noShows.map((n) => n.code).join(', ')}
            </p>
          )}
          <p>
            <strong>{t('limpiar')}:</strong> {report.roomsToClean.map((r) => r.number).join(', ') || '—'}
          </p>
        </div>
      )}
    </section>
  );
}
