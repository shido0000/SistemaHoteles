import { useEffect, useState } from 'react';
import { api } from '../api';

interface Reservation {
  id: string;
  code: string;
  status: string;
  check_in: string;
  check_out: string;
  adults: number;
  children: number;
  total_cents: number;
  channel: string;
}

interface Charge {
  id: string;
  description: string;
  amount_cents: number;
}

function euros(cents: number): string {
  return `${(cents / 100).toFixed(2)} €`;
}

export function Recepcion() {
  const [hotelId, setHotelId] = useState(localStorage.getItem('sh_hotel') ?? '');
  const [reservations, setReservations] = useState<Reservation[]>([]);
  const [selected, setSelected] = useState<string | null>(null);
  const [charges, setCharges] = useState<Charge[]>([]);
  const [chargeDesc, setChargeDesc] = useState('');
  const [chargeAmount, setChargeAmount] = useState('');
  const [error, setError] = useState<string | null>(null);

  async function load() {
    if (!hotelId) return;
    localStorage.setItem('sh_hotel', hotelId);
    setError(null);
    try {
      const res = await api<{ reservations?: Reservation[] } | Reservation[]>(
        `/core-pms/hotels/${hotelId}/reservations?from=${new Date().toISOString().slice(0, 10)}`
      );
      const list = Array.isArray(res) ? res : (res.reservations ?? []);
      setReservations(list);
    } catch (err) {
      setError((err as Error).message);
    }
  }

  useEffect(() => {
    void load();
  }, [hotelId]);

  async function openFolio(code: string) {
    setSelected(code);
    try {
      const res = await api<Reservation>(`/core-pms/reservations/${code}`);
      const detail = res as unknown as { charges?: Charge[] };
      setCharges(detail.charges ?? []);
    } catch (err) {
      setError((err as Error).message);
    }
  }

  async function action(code: string, verb: 'check-in' | 'check-out' | 'no-show') {
    setError(null);
    try {
      await api(`/core-pms/reservations/${code}/${verb}`, { method: 'POST', body: JSON.stringify({}) });
      await load();
    } catch (err) {
      setError((err as Error).message);
    }
  }

  async function postCharge(e: React.FormEvent) {
    e.preventDefault();
    if (!selected) return;
    try {
      await api(`/core-pms/reservations/${selected}/charges`, {
        method: 'POST',
        body: JSON.stringify({ description: chargeDesc, amountCents: Math.round(Number(chargeAmount) * 100) })
      });
      setChargeDesc('');
      setChargeAmount('');
      await openFolio(selected);
    } catch (err) {
      setError((err as Error).message);
    }
  }

  return (
    <section>
      <h1>Recepción</h1>
      <label>
        Hotel ID:{' '}
        <input value={hotelId} onChange={(e) => setHotelId(e.target.value)} placeholder="UUID del hotel" size={40} />
      </label>
      {error && <p className="error">{error}</p>}
      <table>
        <thead>
          <tr>
            <th>Código</th>
            <th>Estado</th>
            <th>Entrada</th>
            <th>Salida</th>
            <th>Pax</th>
            <th>Total</th>
            <th>Acciones</th>
          </tr>
        </thead>
        <tbody>
          {reservations.map((r) => (
            <tr key={r.id}>
              <td>{r.code}</td>
              <td>{r.status}</td>
              <td>{r.check_in}</td>
              <td>{r.check_out}</td>
              <td>{r.adults + r.children}</td>
              <td>{euros(r.total_cents)}</td>
              <td>
                <button onClick={() => action(r.code, 'check-in')}>Check-in</button>{' '}
                <button onClick={() => action(r.code, 'check-out')}>Check-out</button>{' '}
                <button onClick={() => action(r.code, 'no-show')}>No-show</button>{' '}
                <button onClick={() => openFolio(r.code)}>Folio</button>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      {selected && (
        <div className="folio">
          <h2>Folio {selected}</h2>
          <ul>
            {charges.map((c) => (
              <li key={c.id}>
                {c.description}: {euros(c.amount_cents)}
              </li>
            ))}
          </ul>
          <form onSubmit={postCharge}>
            <input value={chargeDesc} onChange={(e) => setChargeDesc(e.target.value)} placeholder="Concepto" required />
            <input
              type="number"
              step="0.01"
              value={chargeAmount}
              onChange={(e) => setChargeAmount(e.target.value)}
              placeholder="Importe €"
              required
            />
            <button type="submit">Añadir cargo</button>
          </form>
        </div>
      )}
    </section>
  );
}
