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

interface BudgetLine {
  month: number;
  department: string;
  budgetRevenueCents: number;
  actualRevenueCents: number;
  revenueVarianceCents: number;
}

interface BudgetVsActual {
  year: number;
  months: BudgetLine[];
  totals: { budgetRevenueCents: number; actualRevenueCents: number };
}

function euros(cents: number): string {
  return `${(cents / 100).toFixed(2)} €`;
}

export function Finanzas() {
  const [hotelId, setHotelId] = useState(localStorage.getItem('sh_hotel') ?? '');
  const [pnl, setPnl] = useState<Pnl | null>(null);
  const [bva, setBva] = useState<BudgetVsActual | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!hotelId) return;
    localStorage.setItem('sh_hotel', hotelId);
    api<Pnl>(`/finance/hotels/${hotelId}/pnl`)
      .then(setPnl)
      .catch((err) => setError((err as Error).message));
    api<BudgetVsActual>(`/finance/hotels/${hotelId}/budget-vs-actual?year=${new Date().getFullYear()}`)
      .then(setBva)
      .catch(() => setBva(null));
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

      <h2>Presupuesto vs real {bva ? `— ${bva.year}` : ''}</h2>
      {bva && bva.months.length > 0 ? (
        <table>
          <thead>
            <tr>
              <th>Mes</th>
              <th>Departamento</th>
              <th>Presupuesto</th>
              <th>Real</th>
              <th>Desviación</th>
            </tr>
          </thead>
          <tbody>
            {bva.months.map((m, i) => (
              <tr key={i}>
                <td>{m.month}</td>
                <td>{m.department}</td>
                <td>{euros(m.budgetRevenueCents)}</td>
                <td>{euros(m.actualRevenueCents)}</td>
                <td>{euros(m.revenueVarianceCents)}</td>
              </tr>
            ))}
            <tr>
              <td colSpan={2}>
                <strong>Total</strong>
              </td>
              <td>
                <strong>{euros(bva.totals.budgetRevenueCents)}</strong>
              </td>
              <td>
                <strong>{euros(bva.totals.actualRevenueCents)}</strong>
              </td>
              <td>
                <strong>{euros(bva.totals.actualRevenueCents - bva.totals.budgetRevenueCents)}</strong>
              </td>
            </tr>
          </tbody>
        </table>
      ) : (
        <p className="muted">Sin presupuesto cargado para el año en curso.</p>
      )}
    </section>
  );
}
