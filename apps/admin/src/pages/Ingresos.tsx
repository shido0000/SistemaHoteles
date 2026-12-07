import { useEffect, useState } from 'react';
import { api } from '../api';

interface ForecastPoint {
  date: string;
  occupiedPct: number;
}

interface Forecast {
  forecast: ForecastPoint[];
}

interface CompsetPoint {
  date: string;
  marketAvgPriceCents: number;
  competitors: number;
}

interface Compset {
  ourAvgPriceCents: number | null;
  marketAvgPriceCents: number | null;
  curve: CompsetPoint[];
}

interface PickupPoint {
  date: string;
  bookings: number;
  roomNights: number;
  revenueCents: number;
}

interface Pickup {
  series: PickupPoint[];
}

function inDays(n: number): string {
  const d = new Date();
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

function euros(cents: number | null): string {
  if (cents === null || cents === undefined) return '—';
  return `${(cents / 100).toFixed(2)} €`;
}

function LineChart({ series, max, color }: { series: Array<{ date: string; value: number }>; max: number; color: string }) {
  if (series.length < 2 || max <= 0) return <p>Sin datos suficientes.</p>;
  const w = 640;
  const h = 180;
  const step = w / (series.length - 1);
  const points = series.map((p, i) => `${i * step},${h - (p.value / max) * h}`).join(' ');
  return (
    <svg width={w} height={h} className="chart">
      <polyline points={points} fill="none" stroke={color} strokeWidth="2" />
      {series.map((p, i) => (
        <circle key={p.date} cx={i * step} cy={h - (p.value / max) * h} r="2" fill={color} />
      ))}
    </svg>
  );
}

export function Ingresos() {
  const hotelId = localStorage.getItem('sh_hotel') ?? '';
  const [forecast, setForecast] = useState<Forecast | null>(null);
  const [compset, setCompset] = useState<Compset | null>(null);
  const [pickup, setPickup] = useState<Pickup | null>(null);
  const [error, setError] = useState<string | null>(null);
  const from = inDays(0);
  const to = inDays(30);

  useEffect(() => {
    if (!hotelId) return;
    Promise.all([
      api<Forecast>(`/revenue/rms/${hotelId}/forecast`, {
        method: 'POST',
        body: JSON.stringify({ from, to })
      }),
      api<Compset>(`/bi/hotels/${hotelId}/compset?from=${from}&to=${to}`),
      api<Pickup>(`/bi/hotels/${hotelId}/pickup?from=${from}&to=${to}`)
    ])
      .then(([f, c, p]) => {
        setForecast(f);
        setCompset(c);
        setPickup(p);
      })
      .catch((err) => setError((err as Error).message));
  }, [hotelId]);

  if (!hotelId) return <p>Configura primero un Hotel ID en el Dashboard.</p>;

  return (
    <section>
      <h1>Ingresos</h1>
      <p className="muted">Horizonte {from} → {to}</p>
      {error && <p className="error">{error}</p>}
      {forecast && (
        <>
          <h2>Forecast de ocupación (30 días)</h2>
          <LineChart
            series={forecast.forecast.map((f) => ({ date: f.date, value: f.occupiedPct }))}
            max={100}
            color="#2563eb"
          />
        </>
      )}
      {compset && compset.curve.length > 0 && (
        <>
          <h2>Curva de precios vs compset</h2>
          <p>
            Nuestro precio medio: <strong>{euros(compset.ourAvgPriceCents)}</strong> · Mercado:{' '}
            <strong>{euros(compset.marketAvgPriceCents)}</strong>
          </p>
          <LineChart
            series={compset.curve.map((c) => ({ date: c.date, value: c.marketAvgPriceCents }))}
            max={Math.max(...compset.curve.map((c) => c.marketAvgPriceCents), compset.ourAvgPriceCents ?? 1)}
            color="#16a34a"
          />
        </>
      )}
      {pickup && pickup.series.length > 0 && (
        <>
          <h2>Pickup de reservas (altas por día)</h2>
          <LineChart
            series={pickup.series.map((s) => ({ date: s.date, value: s.bookings }))}
            max={Math.max(...pickup.series.map((s) => s.bookings))}
            color="#dc2626"
          />
          <table>
            <thead>
              <tr>
                <th>Día</th>
                <th>Reservas</th>
                <th>Roomnights</th>
                <th>Ingresos</th>
              </tr>
            </thead>
            <tbody>
              {pickup.series.map((s) => (
                <tr key={s.date}>
                  <td>{s.date}</td>
                  <td>{s.bookings}</td>
                  <td>{s.roomNights}</td>
                  <td>{euros(s.revenueCents)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </>
      )}
    </section>
  );
}
