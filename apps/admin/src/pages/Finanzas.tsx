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

interface Iva303 {
  casilla01BaseCents: number;
  casilla03CuotaCents: number;
  totalResultadoCents: number;
  invoiceCount: number;
  rectificationCount: number;
  ieetWithheldCents: number;
  modelo216Note: string | null;
}

export function Finanzas() {
  const [hotelId, setHotelId] = useState(localStorage.getItem('sh_hotel') ?? '');
  const [pnl, setPnl] = useState<Pnl | null>(null);
  const [bva, setBva] = useState<BudgetVsActual | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [m303Year, setM303Year] = useState(new Date().getFullYear());
  const [m303Quarter, setM303Quarter] = useState(Math.floor(new Date().getMonth() / 3) + 1);
  const [m303, setM303] = useState<Iva303 | null>(null);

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

  useEffect(() => {
    if (!hotelId) return;
    setM303(null);
    api<Iva303>(`/finance/hotels/${hotelId}/iva/303?year=${m303Year}&quarter=${m303Quarter}`)
      .then(setM303)
      .catch(() => setM303(null));
  }, [hotelId, m303Year, m303Quarter]);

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

      <h2>Modelo 303 — IVA trimestral</h2>
      <label>
        Año:{' '}
        <input
          type="number"
          value={m303Year}
          min={2000}
          max={2100}
          onChange={(e) => setM303Year(Number(e.target.value))}
        />
      </label>{' '}
      <label>
        Trimestre:{' '}
        <select value={m303Quarter} onChange={(e) => setM303Quarter(Number(e.target.value))}>
          {[1, 2, 3, 4].map((q) => (
            <option key={q} value={q}>
              Q{q}
            </option>
          ))}
        </select>
      </label>{' '}
      {m303 && (
        <table>
          <tbody>
            <tr>
              <td>Base imponible (casilla 01)</td>
              <td>{euros(m303.casilla01BaseCents)}</td>
            </tr>
            <tr>
              <td>Cuota repercutida (casilla 03)</td>
              <td>{euros(m303.casilla03CuotaCents)}</td>
            </tr>
            <tr>
              <td>Total resultado</td>
              <td>{euros(m303.totalResultadoCents)}</td>
            </tr>
            <tr>
              <td>Facturas / rectificativas</td>
              <td>
                {m303.invoiceCount} / {m303.rectificationCount}
              </td>
            </tr>
            {m303.modelo216Note && (
              <tr>
                <td>IEET retenido</td>
                <td>{euros(m303.ieetWithheldCents)}</td>
              </tr>
            )}
          </tbody>
        </table>
      )}
      {m303 && (
        <p>
          <a href={`/v1/finance/hotels/${hotelId}/iva/303/${m303Year}/${m303Quarter}/export`} download>
            Descargar libro registro (CSV)
          </a>
        </p>
      )}
    </section>
  );
}
