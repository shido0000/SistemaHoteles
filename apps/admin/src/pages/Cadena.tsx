import { useEffect, useState } from 'react';
import { api } from '../api';
import { t } from '../i18n';

interface ChainKpis {
  from: string;
  to: string;
  hotelCount: number;
  totals: {
    occupancyPct: number | null;
    adrCents: number | null;
    revparCents: number | null;
    roomsSold: number;
    roomsAvailable: number;
    roomRevenueCents: number;
    guestsNights: number;
  };
  perHotel: Array<{
    hotelId: string;
    hotelName: string;
    occupancyPct: number | null;
    adrCents: number | null;
    revparCents: number | null;
    roomRevenueCents: number;
  }>;
}

function euros(cents: number | null): string {
  if (cents === null) return '—';
  return `${(cents / 100).toFixed(2)} €`;
}

export function Cadena() {
  const [kpis, setKpis] = useState<ChainKpis | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const to = new Date().toISOString().slice(0, 10);
    const from = new Date(Date.now() - 30 * 86400000).toISOString().slice(0, 10);
    api<ChainKpis>(`/v1/bi/chain/kpis?from=${from}&to=${to}`)
      .then(setKpis)
      .catch((err) => setError((err as Error).message));
  }, []);

  if (error) return <p className="error">{error}</p>;
  if (!kpis) return <p className="muted">{t('loading')}</p>;

  return (
    <div>
      <h2>{t('cadena')}</h2>
      <p className="muted">
        {kpis.from} → {kpis.to} · {kpis.hotelCount} hoteles
      </p>
      <div className="cards">
        <div className="card">
          <h3>{t('occupancy')}</h3>
          <p>{kpis.totals.occupancyPct ?? '—'}%</p>
        </div>
        <div className="card">
          <h3>{t('adr')}</h3>
          <p>{euros(kpis.totals.adrCents)}</p>
        </div>
        <div className="card">
          <h3>{t('revpar')}</h3>
          <p>{euros(kpis.totals.revparCents)}</p>
        </div>
        <div className="card">
          <h3>{t('revenue')}</h3>
          <p>{euros(kpis.totals.roomRevenueCents)}</p>
        </div>
      </div>
      <table>
        <thead>
          <tr>
            <th>{t('hotel')}</th>
            <th>{t('occupancy')}</th>
            <th>{t('adr')}</th>
            <th>{t('revpar')}</th>
            <th>{t('revenue')}</th>
          </tr>
        </thead>
        <tbody>
          {kpis.perHotel.map((h) => (
            <tr key={h.hotelId}>
              <td>{h.hotelName}</td>
              <td>{h.occupancyPct ?? '—'}%</td>
              <td>{euros(h.adrCents)}</td>
              <td>{euros(h.revparCents)}</td>
              <td>{euros(h.roomRevenueCents)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
