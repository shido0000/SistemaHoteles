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

interface Hotel {
  id: string;
  name: string;
}

interface GuestHit {
  id: string;
  hotelId: string;
  hotelName: string;
  email: string | null;
  firstName: string;
  lastName: string;
  phone: string | null;
}

interface GuestRequest {
  id: string;
  reservationCode: string;
  type: string;
  note: string | null;
  slaMinutes: number;
  status: string;
}

interface LostItem {
  id: string;
  item: string;
  foundLocation: string | null;
  foundDate: string;
  roomNumber: string | null;
  status: string;
  returnedTo: string | null;
}

function euros(cents: number): string {
  return `${(cents / 100).toFixed(2)} €`;
}

export function Recepcion() {
  const [hotelId, setHotelId] = useState(localStorage.getItem('sh_hotel') ?? '');
  const [reservations, setReservations] = useState<Reservation[]>([]);
  const [selected, setSelected] = useState<string | null>(null);
  const [selectedStatus, setSelectedStatus] = useState<string | null>(null);
  const [charges, setCharges] = useState<Charge[]>([]);
  const [chargeDesc, setChargeDesc] = useState('');
  const [chargeAmount, setChargeAmount] = useState('');
  const [error, setError] = useState<string | null>(null);

  const [searchQ, setSearchQ] = useState('');
  const [hits, setHits] = useState<GuestHit[] | null>(null);

  const [hotels, setHotels] = useState<Hotel[]>([]);
  const [transferTarget, setTransferTarget] = useState('');
  const [transferReason, setTransferReason] = useState('');
  const [transferConsent, setTransferConsent] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);

  const [requests, setRequests] = useState<GuestRequest[]>([]);
  const [lostItems, setLostItems] = useState<LostItem[]>([]);
  const [reqCode, setReqCode] = useState('');
  const [reqType, setReqType] = useState('other');
  const [reqNote, setReqNote] = useState('');
  const [lostItem, setLostItem] = useState('');
  const [lostWhere, setLostWhere] = useState('');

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
    api<Hotel[]>('/core-pms/hotels')
      .then(setHotels)
      .catch(() => setHotels([]));
  }, [hotelId]);

  async function loadFront() {
    if (!hotelId) return;
    try {
      const [reqs, lost] = await Promise.all([
        api<GuestRequest[]>(`/core-pms/hotels/${hotelId}/requests?status=open`),
        api<LostItem[]>(`/core-pms/hotels/${hotelId}/lost-and-found?status=stored`)
      ]);
      setRequests(reqs);
      setLostItems(lost);
    } catch {
      setRequests([]);
      setLostItems([]);
    }
  }

  useEffect(() => {
    void loadFront();
  }, [hotelId]);

  async function createRequest(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    try {
      await api(`/core-pms/reservations/${reqCode}/requests`, {
        method: 'POST',
        body: JSON.stringify({ type: reqType, note: reqNote || undefined })
      });
      setReqCode('');
      setReqNote('');
      setNotice('Petición creada');
      await loadFront();
    } catch (err) {
      setError((err as Error).message);
    }
  }

  async function completeRequest(id: string) {
    setError(null);
    try {
      await api(`/core-pms/requests/${id}/complete`, { method: 'POST' });
      await loadFront();
    } catch (err) {
      setError((err as Error).message);
    }
  }

  async function createLostItem(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    try {
      await api(`/core-pms/hotels/${hotelId}/lost-and-found`, {
        method: 'POST',
        body: JSON.stringify({
          item: lostItem,
          foundLocation: lostWhere || undefined,
          foundDate: new Date().toISOString().slice(0, 10)
        })
      });
      setLostItem('');
      setLostWhere('');
      setNotice('Objeto registrado');
      await loadFront();
    } catch (err) {
      setError((err as Error).message);
    }
  }

  async function returnItem(id: string) {
    setError(null);
    try {
      await api(`/core-pms/lost-and-found/${id}/return`, {
        method: 'POST',
        body: JSON.stringify({ returnedTo: 'Cliente' })
      });
      await loadFront();
    } catch (err) {
      setError((err as Error).message);
    }
  }

  async function openFolio(code: string, status?: string) {
    setSelected(code);
    setSelectedStatus(status ?? null);
    try {
      const res = await api<Reservation>(`/core-pms/reservations/${code}`);
      const detail = res as unknown as { charges?: Charge[]; status?: string };
      setCharges(detail.charges ?? []);
      if (detail.status) setSelectedStatus(detail.status);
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
      await openFolio(selected, selectedStatus ?? undefined);
    } catch (err) {
      setError((err as Error).message);
    }
  }

  async function searchGuests(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    try {
      const res = await api<GuestHit[]>(`/core-pms/guests/search?q=${encodeURIComponent(searchQ)}`);
      setHits(res);
    } catch (err) {
      setError((err as Error).message);
    }
  }

  async function transfer(e: React.FormEvent) {
    e.preventDefault();
    if (!selected || !transferTarget) return;
    setError(null);
    setNotice(null);
    try {
      const res = await api<{ to: { code: string }; movedCharges: number }>(
        `/core-pms/reservations/${selected}/transfer`,
        {
          method: 'POST',
          body: JSON.stringify({
            targetHotelId: transferTarget,
            reason: transferReason || undefined,
            rgpdConsent: transferConsent,
            rgpdBasis: 'contract'
          })
        }
      );
      setNotice(
        `Reserva traspasada a ${hotels.find((h) => h.id === transferTarget)?.name ?? 'otro hotel'}: ` +
          `nueva reserva ${res.to.code} con ${res.movedCharges} cargo(s) movidos.`
      );
      setSelected(null);
      setTransferTarget('');
      setTransferReason('');
      setTransferConsent(false);
      await load();
    } catch (err) {
      setError((err as Error).message);
    }
  }

  const transferable = selectedStatus === 'pending' || selectedStatus === 'confirmed';

  return (
    <section>
      <h1>Recepción</h1>
      <label>
        Hotel ID:{' '}
        <input value={hotelId} onChange={(e) => setHotelId(e.target.value)} placeholder="UUID del hotel" size={40} />
      </label>
      {error && <p className="error">{error}</p>}
      {notice && <p className="notice">{notice}</p>}

      <h2>Buscar cliente (todos los hoteles)</h2>
      <form onSubmit={searchGuests}>
        <input
          value={searchQ}
          onChange={(e) => setSearchQ(e.target.value)}
          placeholder="Nombre, email o teléfono"
          size={34}
          required
          minLength={2}
        />{' '}
        <button type="submit">Buscar</button>
      </form>
      {hits !== null && (
        <table>
          <thead>
            <tr>
              <th>Cliente</th>
              <th>Email</th>
              <th>Teléfono</th>
              <th>Hotel</th>
              <th></th>
            </tr>
          </thead>
          <tbody>
            {hits.length === 0 && (
              <tr>
                <td colSpan={5}>Sin resultados.</td>
              </tr>
            )}
            {hits.map((g) => (
              <tr key={g.id}>
                <td>
                  {g.lastName}, {g.firstName}
                </td>
                <td>{g.email ?? '—'}</td>
                <td>{g.phone ?? '—'}</td>
                <td>{g.hotelName}</td>
                <td>
                  <button
                    onClick={() => {
                      setHotelId(g.hotelId);
                      window.scrollTo({ top: 0 });
                    }}
                  >
                    Ver reservas de este hotel
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}

      <h2>Reservas</h2>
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
                <button onClick={() => openFolio(r.code, r.status)}>Folio</button>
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

          {transferable && (
            <>
              <h3>Traspasar a otro hotel</h3>
              <p className="muted">
                Mueve la reserva, el huésped y su folio al hotel destino. Requiere consentimiento RGPD del cliente
                para transferir sus datos personales entre hoteles.
              </p>
              <form onSubmit={transfer}>
                <select value={transferTarget} onChange={(e) => setTransferTarget(e.target.value)} required>
                  <option value="">Hotel destino…</option>
                  {hotels
                    .filter((h) => h.id !== hotelId)
                    .map((h) => (
                      <option key={h.id} value={h.id}>
                        {h.name}
                      </option>
                    ))}
                </select>{' '}
                <input
                  value={transferReason}
                  onChange={(e) => setTransferReason(e.target.value)}
                  placeholder="Motivo (opcional)"
                  size={24}
                />{' '}
                <label>
                  <input
                    type="checkbox"
                    checked={transferConsent}
                    onChange={(e) => setTransferConsent(e.target.checked)}
                    required
                  />{' '}
                  El cliente consiente la transferencia de sus datos (RGPD)
                </label>{' '}
                <button type="submit" disabled={!transferTarget || !transferConsent}>
                  Traspasar
                </button>
              </form>
            </>
          )}
        </div>
      )}

      <h2>Peticiones de huésped (abiertas)</h2>
      <table>
        <thead>
          <tr>
            <th>Reserva</th>
            <th>Tipo</th>
            <th>Nota</th>
            <th>Acciones</th>
          </tr>
        </thead>
        <tbody>
          {requests.map((r) => (
            <tr key={r.id}>
              <td>{r.reservationCode}</td>
              <td>{r.type}</td>
              <td>{r.note ?? '—'}</td>
              <td>
                <button onClick={() => completeRequest(r.id)}>Completar</button>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      <form onSubmit={createRequest} className="inline-form">
        <input placeholder="Código de reserva" value={reqCode} onChange={(e) => setReqCode(e.target.value)} required />
        <select value={reqType} onChange={(e) => setReqType(e.target.value)}>
          <option value="wake_up">Despertador</option>
          <option value="amenity">Amenity</option>
          <option value="cleaning">Limpieza</option>
          <option value="maintenance">Mantenimiento</option>
          <option value="transport">Transporte</option>
          <option value="other">Otra</option>
        </select>
        <input placeholder="Nota (opcional)" value={reqNote} onChange={(e) => setReqNote(e.target.value)} />
        <button type="submit">Crear petición</button>
      </form>

      <h2>Objetos perdidos (en custodia)</h2>
      <table>
        <thead>
          <tr>
            <th>Objeto</th>
            <th>Lugar</th>
            <th>Fecha</th>
            <th>Hab.</th>
            <th>Acciones</th>
          </tr>
        </thead>
        <tbody>
          {lostItems.map((l) => (
            <tr key={l.id}>
              <td>{l.item}</td>
              <td>{l.foundLocation ?? '—'}</td>
              <td>{l.foundDate}</td>
              <td>{l.roomNumber ?? '—'}</td>
              <td>
                <button onClick={() => returnItem(l.id)}>Devolver</button>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      <form onSubmit={createLostItem} className="inline-form">
        <input placeholder="Objeto encontrado" value={lostItem} onChange={(e) => setLostItem(e.target.value)} required />
        <input placeholder="Lugar (opcional)" value={lostWhere} onChange={(e) => setLostWhere(e.target.value)} />
        <button type="submit">Registrar objeto</button>
      </form>
    </section>
  );
}
