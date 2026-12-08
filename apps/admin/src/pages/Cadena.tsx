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

interface ChainAvailabilityHotel {
  hotelId: string;
  name: string;
  city: string | null;
  bookable: boolean;
  roomTypes: Array<{
    id: string;
    code: string;
    name: string;
    maxOccupancy: number;
    minAvailable: number;
    fromPriceCents: number | null;
  }>;
}

export function Cadena() {
  const [kpis, setKpis] = useState<ChainKpis | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [avFrom, setAvFrom] = useState(() => new Date(Date.now() + 86400000).toISOString().slice(0, 10));
  const [avTo, setAvTo] = useState(() => new Date(Date.now() + 2 * 86400000).toISOString().slice(0, 10));
  const [avCity, setAvCity] = useState('');
  const [avResults, setAvResults] = useState<ChainAvailabilityHotel[] | null>(null);
  const [avLoading, setAvLoading] = useState(false);

  async function searchAvailability() {
    setAvLoading(true);
    try {
      const params = new URLSearchParams({ from: avFrom, to: avTo });
      if (avCity.trim()) params.set('city', avCity.trim());
      const data = await api<{ hotels: ChainAvailabilityHotel[] }>(`/v1/core-pms/chain/availability?${params.toString()}`);
      setAvResults(data.hotels);
      setError(null);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setAvLoading(false);
    }
  }

  useEffect(() => {
    const to = new Date().toISOString().slice(0, 10);
    const from = new Date(Date.now() - 30 * 86400000).toISOString().slice(0, 10);
    api<ChainKpis>(`/v1/bi/chain/kpis?from=${from}&to=${to}`)
      .then(setKpis)
      .catch((err) => setError((err as Error).message));
  }, []);

  if (error && !kpis) return <p className="error">{error}</p>;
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
      <h3>{t('dispCadena')}</h3>
      <div className="rt-row">
        <label>
          {t('desde')}{' '}
          <input type="date" value={avFrom} onChange={(e) => setAvFrom(e.target.value)} />
        </label>{' '}
        <label>
          {t('hasta')}{' '}
          <input type="date" value={avTo} onChange={(e) => setAvTo(e.target.value)} />
        </label>{' '}
        <label>
          {t('city')}{' '}
          <input value={avCity} onChange={(e) => setAvCity(e.target.value)} placeholder="Barcelona" />
        </label>{' '}
        <button onClick={searchAvailability} disabled={avLoading}>
          {t('buscar')}
        </button>
      </div>
      {avResults && (
        <table>
          <thead>
            <tr>
              <th>{t('hotel')}</th>
              <th>{t('city')}</th>
              <th>{t('tipo')}</th>
              <th>{t('disponibles')}</th>
              <th>{t('desdePrecio')}</th>
            </tr>
          </thead>
          <tbody>
            {avResults.length === 0 && (
              <tr>
                <td colSpan={5}>{t('sinResultados')}</td>
              </tr>
            )}
            {avResults.map((h) =>
              h.roomTypes.map((rt) => (
                <tr key={`${h.hotelId}-${rt.id}`}>
                  <td>{h.name}</td>
                  <td>{h.city ?? '—'}</td>
                  <td>{rt.name}</td>
                  <td>{rt.minAvailable}</td>
                  <td>{euros(rt.fromPriceCents)}</td>
                </tr>
              ))
            )}
          </tbody>
        </table>
      )}
    </div>
  );
}
