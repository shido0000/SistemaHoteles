import { useEffect, useState } from 'react';
import { api } from '../api';

interface PnlLine {
  concept: string;
  amountCents: number;
}

interface Pnl {
  revenue: PnlLine[];
  expenses: PnlLine[];
  grossProfitCents?: number;
  netProfitCents?: number;
}

function euros(cents: number): string {
  return `${(cents / 100).toFixed(2)} €`;
}

export function Finanzas() {
  const [hotelId, setHotelId] = useState(localStorage.getItem('sh_hotel') ?? '');
  const [pnl, setPnl] = useState<Pnl | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!hotelId) return;
    localStorage.setItem('sh_hotel', hotelId);
    api<Pnl>(`/finance/hotels/${hotelId}/pnl`)
      .then(setPnl)
      .catch((err) => setError((err as Error).message));
  }, [hotelId]);

  return (
    <section>
      <h1>Finanzas — P&amp;L</h1>
      <label>
        Hotel ID:{' '}
        <input value={hotelId} onChange={(e) => setHotelId(e.target.value)} placeholder="UUID del hotel" size={40} />
      </label>
      {error && <p className="error">{error}</p>}
      {pnl && (
        <div className="cards">
          <div className="card">
            <h3>Ingresos</h3>
            <ul>
              {(pnl.revenue ?? []).map((l) => (
                <li key={l.concept}>
                  {l.concept}: {euros(l.amountCents)}
                </li>
              ))}
            </ul>
          </div>
          <div className="card">
            <h3>Gastos</h3>
            <ul>
              {(pnl.expenses ?? []).map((l) => (
                <li key={l.concept}>
                  {l.concept}: {euros(l.amountCents)}
                </li>
              ))}
            </ul>
          </div>
          <div className="card">
            <h3>Beneficio</h3>
            <p>{euros(pnl.netProfitCents ?? pnl.grossProfitCents ?? 0)}</p>
          </div>
        </div>
      )}
    </section>
  );
}
