import { useCallback, useEffect, useState } from 'react';
import { api } from '../api';
import { t } from '../i18n';

interface Promo {
  id: string;
  code: string;
  pctOff: number | null;
  centsOff: number | null;
  redemptions: number;
  active: boolean;
}

interface WaitlistEntry {
  id: string;
  guestEmail: string;
  guestName: string;
  checkIn: string;
  checkOut: string;
  status: string;
  convertedCode: string | null;
}

interface Block {
  id: string;
  name: string;
  roomsBlocked: number;
  pickup: { roomsSold: number; roomsLeft: number; revenueCents: number };
  status: string;
}

interface CorporateAccount {
  accountId: string;
  name: string;
  exposureCents: number;
  buckets: { current: number; d31_60: number; d61_90: number; d90_plus: number };
}

interface Restriction {
  id: string;
  roomTypeId: string | null;
  fromDate: string;
  toDate: string;
  minStay: number | null;
  closedToArrival: boolean;
  closedToDeparture: boolean;
}

interface WaitlistMatch {
  id: string;
  roomsAvailable: number;
  available: boolean;
}

interface ParityReport {
  ratesChecked: number;
  violations: Array<{
    channelId: string;
    channelName: string;
    date: string;
    roomTypeCode: string;
    directPriceCents: number;
    sellPriceCents: number;
  }>;
}

export function Comercial({ hotelId }: { hotelId: string }) {
  const [promos, setPromos] = useState<Promo[]>([]);
  const [waitlist, setWaitlist] = useState<WaitlistEntry[]>([]);
  const [blocks, setBlocks] = useState<Block[]>([]);
  const [accounts, setAccounts] = useState<CorporateAccount[]>([]);
  const [promoCode, setPromoCode] = useState('');
  const [promoPct, setPromoPct] = useState('10');
  const [blockName, setBlockName] = useState('');
  const [blockRooms, setBlockRooms] = useState('10');
  const [corpName, setCorpName] = useState('');
  const [corpPct, setCorpPct] = useState('10');
  const [corpLimit, setCorpLimit] = useState('');
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [parity, setParity] = useState<ParityReport | null>(null);
  const [restrictions, setRestrictions] = useState<Restriction[]>([]);
  const [matches, setMatches] = useState<Record<string, WaitlistMatch>>({});
  const [roomTypes, setRoomTypes] = useState<Array<{ id: string; code: string }>>([]);
  const [restrRoomType, setRestrRoomType] = useState('');
  const [restrFrom, setRestrFrom] = useState('');
  const [restrTo, setRestrTo] = useState('');
  const [restrMinStay, setRestrMinStay] = useState('');
  const [restrCta, setRestrCta] = useState(false);
  const [restrCtd, setRestrCtd] = useState(false);

  useEffect(() => {
    if (!hotelId) return;
    const from = new Date().toISOString().slice(0, 10);
    const to = new Date(Date.now() + 30 * 86400000).toISOString().slice(0, 10);
    api<ParityReport>(`/channel-manager/parity?hotelId=${hotelId}&from=${from}&to=${to}`)
      .then(setParity)
      .catch(() => setParity(null));
    api<Array<{ id: string; code: string }>>(`/core-pms/hotels/${hotelId}/room-types`)
      .then(setRoomTypes)
      .catch(() => setRoomTypes([]));
  }, [hotelId]);

  const load = useCallback(async () => {
    if (!hotelId) return;
    try {
      const [promoList, wait, blockList, corpList, restrList, matchList] = await Promise.all([
        api<Promo[]>(`/booking-engine/hotels/${hotelId}/promocodes`).catch(() => []),
        api<WaitlistEntry[]>(`/core-pms/hotels/${hotelId}/waitlist`),
        api<Block[]>(`/core-pms/hotels/${hotelId}/group-blocks`),
        api<CorporateAccount[]>(`/core-pms/hotels/${hotelId}/corporate/ar-aging`),
        api<Restriction[]>(`/core-pms/hotels/${hotelId}/restrictions`),
        api<{ matches: WaitlistMatch[] }>(`/core-pms/hotels/${hotelId}/waitlist/matches`)
      ]);
      setPromos(promoList);
      setWaitlist(wait);
      setBlocks(blockList);
      setAccounts(corpList);
      setRestrictions(restrList);
      setMatches(Object.fromEntries(matchList.matches.map((m) => [m.id, m])));
      setError(null);
    } catch (err) {
      setError((err as Error).message);
    }
  }, [hotelId]);

  useEffect(() => {
    load();
  }, [load]);

  async function createPromo(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    try {
      await api(`/booking-engine/hotels/${hotelId}/promocodes`, {
        method: 'POST',
        body: JSON.stringify({ code: promoCode, pctOff: Number(promoPct) })
      });
      setPromoCode('');
      setNotice(t('promoCreated'));
      await load();
    } catch (err) {
      setError((err as Error).message);
    }
  }

  async function convert(entryId: string) {
    setError(null);
    try {
      await api(`/core-pms/waitlist/${entryId}/convert`, { method: 'POST', body: JSON.stringify({}) });
      setNotice(t('waitlistConverted'));
      await load();
    } catch (err) {
      setError((err as Error).message);
    }
  }

  async function createBlock(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    try {
      const from = new Date();
      from.setUTCDate(from.getUTCDate() + 30);
      const to = new Date(from);
      to.setUTCDate(to.getUTCDate() + 2);
      await api(`/core-pms/hotels/${hotelId}/group-blocks`, {
        method: 'POST',
        body: JSON.stringify({
          name: blockName,
          roomTypeId: (await api<Array<{ id: string; code: string }>>(`/core-pms/hotels/${hotelId}/room-types`))[0]?.id,
          fromDate: from.toISOString().slice(0, 10),
          toDate: to.toISOString().slice(0, 10),
          roomsBlocked: Number(blockRooms)
        })
      });
      setBlockName('');
      setNotice(t('blockCreated'));
      await load();
    } catch (err) {
      setError((err as Error).message);
    }
  }

  async function createRestriction(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    try {
      await api(`/core-pms/hotels/${hotelId}/restrictions`, {
        method: 'POST',
        body: JSON.stringify({
          ...(restrRoomType ? { roomTypeId: restrRoomType } : {}),
          fromDate: restrFrom,
          toDate: restrTo,
          ...(restrMinStay ? { minStay: Number(restrMinStay) } : {}),
          closedToArrival: restrCta,
          closedToDeparture: restrCtd
        })
      });
      setRestrFrom('');
      setRestrTo('');
      setRestrMinStay('');
      setRestrCta(false);
      setRestrCtd(false);
      setNotice(t('restriccionCreada'));
      await load();
    } catch (err) {
      setError((err as Error).message);
    }
  }

  async function deleteRestriction(id: string) {
    setError(null);
    try {
      await api(`/core-pms/restrictions/${id}`, { method: 'DELETE' });
      setNotice(t('restriccionEliminada'));
      await load();
    } catch (err) {
      setError((err as Error).message);
    }
  }

  async function createAccount(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    try {
      await api(`/core-pms/hotels/${hotelId}/corporate-accounts`, {
        method: 'POST',
        body: JSON.stringify({
          name: corpName,
          discountPct: Number(corpPct),
          ...(corpLimit ? { creditLimitCents: Math.round(Number(corpLimit) * 100) } : {})
        })
      });
      setCorpName('');
      setNotice(t('cuentaCreada'));
      await load();
    } catch (err) {
      setError((err as Error).message);
    }
  }

  return (
    <section>
      <h2>{t('comercial')}</h2>
      {error && <p className="error">{error}</p>}
      {notice && <p className="notice">{notice}</p>}

      <h3>{t('cuentasCorporativas')}</h3>
      <table>
        <thead>
          <tr>
            <th>{t('name')}</th>
            <th>{t('exposicion')}</th>
            <th>0-30</th>
            <th>31-60</th>
            <th>61-90</th>
            <th>90+</th>
          </tr>
        </thead>
        <tbody>
          {accounts.map((a) => (
            <tr key={a.accountId}>
              <td>{a.name}</td>
              <td>{(a.exposureCents / 100).toFixed(2)} €</td>
              <td>{(a.buckets.current / 100).toFixed(2)}</td>
              <td>{(a.buckets.d31_60 / 100).toFixed(2)}</td>
              <td>{(a.buckets.d61_90 / 100).toFixed(2)}</td>
              <td>{(a.buckets.d90_plus / 100).toFixed(2)}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <form onSubmit={createAccount} className="inline-form">
        <input placeholder={t('nombreEmpresa')} value={corpName} onChange={(e) => setCorpName(e.target.value)} required />
        <input type="number" min="0" max="100" value={corpPct} onChange={(e) => setCorpPct(e.target.value)} required />
        <input type="number" min="0" placeholder={t('limiteCredito')} value={corpLimit} onChange={(e) => setCorpLimit(e.target.value)} />
        <button type="submit">{t('create')}</button>
      </form>

      <h3>{t('promocodes')}</h3>
      <table>
        <thead>
          <tr>
            <th>{t('code')}</th>
            <th>%</th>
            <th>{t('usos')}</th>
            <th>{t('status')}</th>
          </tr>
        </thead>
        <tbody>
          {promos.map((p) => (
            <tr key={p.id}>
              <td>{p.code}</td>
              <td>{p.pctOff ?? '—'}</td>
              <td>{p.redemptions}</td>
              <td>{p.active ? '✓' : '✗'}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <form onSubmit={createPromo} className="inline-form">
        <input placeholder={t('code')} value={promoCode} onChange={(e) => setPromoCode(e.target.value)} required minLength={3} />
        <input type="number" min="1" max="100" value={promoPct} onChange={(e) => setPromoPct(e.target.value)} required />
        <button type="submit">{t('create')}</button>
      </form>

      <h3>{t('waitlist')}</h3>
      <table>
        <thead>
          <tr>
            <th>{t('guest')}</th>
            <th>{t('fechas')}</th>
            <th>{t('disponibilidad')}</th>
            <th>{t('status')}</th>
            <th>{t('actions')}</th>
          </tr>
        </thead>
        <tbody>
          {waitlist.map((w) => {
            const match = matches[w.id];
            return (
              <tr key={w.id}>
                <td>
                  {w.guestName} ({w.guestEmail})
                </td>
                <td>
                  {w.checkIn} → {w.checkOut}
                </td>
                <td>
                  {w.status === 'waiting' && match
                    ? match.available
                      ? `✓ ${match.roomsAvailable} ${t('habitacionesLibres')}`
                      : '✗'
                    : '—'}
                </td>
                <td>{w.convertedCode ?? w.status}</td>
                <td>
                  {w.status === 'waiting' && (
                    <button onClick={() => convert(w.id)} disabled={match ? !match.available : false}>
                      {t('convertir')}
                    </button>
                  )}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>

      <h3>{t('restricciones')}</h3>
      <table>
        <thead>
          <tr>
            <th>{t('roomTypes')}</th>
            <th>{t('fechas')}</th>
            <th>{t('minEstancia')}</th>
            <th>{t('cierreLlegadas')}</th>
            <th>{t('cierreSalidas')}</th>
            <th>{t('actions')}</th>
          </tr>
        </thead>
        <tbody>
          {restrictions.length === 0 && (
            <tr>
              <td colSpan={6}>—</td>
            </tr>
          )}
          {restrictions.map((r) => (
            <tr key={r.id}>
              <td>{r.roomTypeId ? (roomTypes.find((rt) => rt.id === r.roomTypeId)?.code ?? r.roomTypeId.slice(0, 8)) : t('todasHabitaciones')}</td>
              <td>
                {r.fromDate} → {r.toDate}
              </td>
              <td>{r.minStay ?? '—'}</td>
              <td>{r.closedToArrival ? '✓' : '—'}</td>
              <td>{r.closedToDeparture ? '✓' : '—'}</td>
              <td>
                <button onClick={() => deleteRestriction(r.id)}>✗</button>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      <form onSubmit={createRestriction} className="inline-form">
        <select value={restrRoomType} onChange={(e) => setRestrRoomType(e.target.value)}>
          <option value="">{t('todasHabitaciones')}</option>
          {roomTypes.map((rt) => (
            <option key={rt.id} value={rt.id}>
              {rt.code}
            </option>
          ))}
        </select>
        <input type="date" value={restrFrom} onChange={(e) => setRestrFrom(e.target.value)} required />
        <input type="date" value={restrTo} onChange={(e) => setRestrTo(e.target.value)} required />
        <input type="number" min="1" max="30" placeholder={t('minEstancia')} value={restrMinStay} onChange={(e) => setRestrMinStay(e.target.value)} />
        <label>
          <input type="checkbox" checked={restrCta} onChange={(e) => setRestrCta(e.target.checked)} /> {t('cierreLlegadas')}
        </label>
        <label>
          <input type="checkbox" checked={restrCtd} onChange={(e) => setRestrCtd(e.target.checked)} /> {t('cierreSalidas')}
        </label>
        <button type="submit">{t('create')}</button>
      </form>

      <h3>{t('bloques')}</h3>
      <table>
        <thead>
          <tr>
            <th>{t('name')}</th>
            <th>{t('bloqueadas')}</th>
            <th>{t('vendidas')}</th>
            <th>{t('libres')}</th>
            <th>{t('status')}</th>
          </tr>
        </thead>
        <tbody>
          {blocks.map((b) => (
            <tr key={b.id}>
              <td>{b.name}</td>
              <td>{b.roomsBlocked}</td>
              <td>{b.pickup.roomsSold}</td>
              <td>{b.pickup.roomsLeft}</td>
              <td>{b.status}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <form onSubmit={createBlock} className="inline-form">
        <input placeholder={t('nombreGrupo')} value={blockName} onChange={(e) => setBlockName(e.target.value)} required minLength={2} />
        <input type="number" min="1" value={blockRooms} onChange={(e) => setBlockRooms(e.target.value)} required />
        <button type="submit">{t('create')}</button>
      </form>

      {parity && (
        <>
          <h3>{t('paridad')}</h3>
          <p className="muted">
            {t('tarifasComparadas')}: {parity.ratesChecked}
          </p>
          <table>
            <thead>
              <tr>
                <th>{t('canal')}</th>
                <th>{t('fecha')}</th>
                <th>{t('tipo')}</th>
                <th>{t('precioDirecto')}</th>
                <th>{t('precioOta')}</th>
              </tr>
            </thead>
            <tbody>
              {parity.violations.length === 0 && (
                <tr>
                  <td colSpan={5}>{t('sinInfracciones')}</td>
                </tr>
              )}
              {parity.violations.map((v, i) => (
                <tr key={i}>
                  <td>{v.channelName}</td>
                  <td>{v.date}</td>
                  <td>{v.roomTypeCode}</td>
                  <td>{(v.directPriceCents / 100).toFixed(2)} €</td>
                  <td>{(v.sellPriceCents / 100).toFixed(2)} €</td>
                </tr>
              ))}
            </tbody>
          </table>
        </>
      )}
    </section>
  );
}
