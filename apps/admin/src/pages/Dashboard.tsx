import { useEffect, useState } from 'react';
import { api } from '../api';

interface KpiNight {
  date: string;
  sold: number;
  revenueCents: number;
}

interface Kpis {
  occupancyPct: number | null;
  adrCents: number | null;
  revparCents: number | null;
  roomsSold: number;
  roomsAvailable: number;
  roomRevenueCents: number;
  byNight: KpiNight[];
  byChannel: Array<{ channel: string; reservations: number; revenueCents: number }>;
}

interface Alerts {
  revparCents: number | null;
  thresholdCents: number;
  alerts: Array<{ type: string; message: string }>;
}

function daysAgo(n: number): string {
  const d = new Date();
  d.setUTCDate(d.getUTCDate() - n);
  return d.toISOString().slice(0, 10);
}

function euros(cents: number | null): string {
  if (cents === null) return '—';
  return `${(cents / 100).toFixed(2)} €`;
}

interface CurvePoint {
  date: string;
  marketAvgPriceCents: number;
  competitors: number;
}

interface Curve {
  ourAvgPriceCents: number | null;
  curve: CurvePoint[];
}

function PriceCurveChart({ curve }: { curve: Curve }) {
  if (curve.curve.length === 0) return <p>Sin datos de compset.</p>;
  const w = 640;
  const h = 180;
  const max = Math.max(...curve.curve.map((p) => p.marketAvgPriceCents), curve.ourAvgPriceCents ?? 0) * 1.1 || 1;
  const step = w / Math.max(curve.curve.length - 1, 1);
  const marketPoints = curve.curve.map((p, i) => `${i * step},${h - (p.marketAvgPriceCents / max) * h}`).join(' ');
  const ourY = curve.ourAvgPriceCents !== null ? h - (curve.ourAvgPriceCents / max) * h : null;
  return (
    <svg width={w} height={h} className="chart">
      <polyline points={marketPoints} fill="none" stroke="#16a34a" strokeWidth="2" />
      {ourY !== null && (
        <line x1={0} y1={ourY} x2={w} y2={ourY} stroke="#2563eb" strokeWidth="2" strokeDasharray="6 4" />
      )}
    </svg>
  );
}

function SvgChart({ nights, rooms }: { nights: KpiNight[]; rooms: number }) {
  if (nights.length === 0 || rooms === 0) return <p>Sin datos de ocupación.</p>;
  const w = 640;
  const h = 180;
  const step = w / Math.max(nights.length - 1, 1);
  const points = nights.map((n, i) => `${i * step},${h - (n.sold / rooms) * h}`).join(' ');
  return (
    <svg width={w} height={h} className="chart">
      <polyline points={points} fill="none" stroke="#2563eb" strokeWidth="2" />
      {nights.map((n, i) => (
        <circle key={n.date} cx={i * step} cy={h - (n.sold / rooms) * h} r="2" fill="#2563eb" />
      ))}
    </svg>
  );
}

export function Dashboard() {
  const [hotelId, setHotelId] = useState(localStorage.getItem('sh_hotel') ?? '');
  const [kpis, setKpis] = useState<Kpis | null>(null);
  const [alerts, setAlerts] = useState<Alerts | null>(null);
  const [curve, setCurve] = useState<Curve | null>(null);
  const [error, setError] = useState<string | null>(null);
  const to = daysAgo(0);
  const from = daysAgo(30);

  useEffect(() => {
    if (!hotelId) return;
    localStorage.setItem('sh_hotel', hotelId);
    Promise.all([
      api<Kpis>(`/bi/hotels/${hotelId}/kpis?from=${from}&to=${to}`),
      api<Alerts>(`/bi/hotels/${hotelId}/alerts?revparBelowCents=5000&from=${from}&to=${to}`),
      api<Curve>(`/revenue/compset/${hotelId}/curve?from=${from}&to=${to}`).catch(() => null)
    ])
      .then(([k, a, c]) => {
        setKpis(k);
        setAlerts(a);
        setCurve(c);
      })
      .catch((err) => setError((err as Error).message));
  }, [hotelId]);

  return (
    <section>
      <h1>Dashboard</h1>
      <label>
        Hotel ID:{' '}
        <input value={hotelId} onChange={(e) => setHotelId(e.target.value)} placeholder="UUID del hotel" size={40} />
      </label>
      {error && <p className="error">{error}</p>}
      {kpis && (
        <>
          <div className="cards">
            <div className="card">
              <h3>Ocupación</h3>
              <p>{kpis.occupancyPct ?? '—'}%</p>
            </div>
            <div className="card">
              <h3>ADR</h3>
              <p>{euros(kpis.adrCents)}</p>
            </div>
            <div className="card">
              <h3>RevPAR</h3>
              <p>{euros(kpis.revparCents)}</p>
            </div>
            <div className="card">
              <h3>Ingresos habitaciones</h3>
              <p>{euros(kpis.roomRevenueCents)}</p>
            </div>
          </div>
          {alerts && alerts.alerts.length > 0 && (
            <div className="alert">
              {alerts.alerts.map((a, i) => (
                <p key={i}>⚠️ {a.message}</p>
              ))}
            </div>
          )}
          <h2>Ocupación por noche (últimos 30 días)</h2>
          <SvgChart nights={kpis.byNight} rooms={Math.ceil(kpis.roomsAvailable / 30)} />
          {curve && (
            <>
              <h2>Curva de precios vs compset (últimos 30 días)</h2>
              <PriceCurveChart curve={curve} />
              <p className="muted">
                Nuestro precio medio: {euros(curve.ourAvgPriceCents)} — línea verde: mercado
              </p>
            </>
          )}
          <h2>Por canal</h2>
          <table>
            <thead>
              <tr>
                <th>Canal</th>
                <th>Reservas</th>
                <th>Ingresos</th>
              </tr>
            </thead>
            <tbody>
              {kpis.byChannel.map((c) => (
                <tr key={c.channel}>
                  <td>{c.channel}</td>
                  <td>{c.reservations}</td>
                  <td>{euros(c.revenueCents)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </>
      )}
    </section>
  );
}
