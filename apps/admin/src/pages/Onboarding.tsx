import { useState } from 'react';
import { api } from '../api';
import { t } from '../i18n';

interface RoomTypeDraft {
  code: string;
  name: string;
  maxOccupancy: number;
  totalRooms: number;
  basePriceCents: number;
}

const emptyDraft = (): RoomTypeDraft => ({ code: '', name: '', maxOccupancy: 2, totalRooms: 10, basePriceCents: 10000 });

export function Onboarding({ onCreated }: { onCreated: () => void }) {
  const [step, setStep] = useState(1);
  const [name, setName] = useState('');
  const [city, setCity] = useState('Barcelona');
  const [taxId, setTaxId] = useState('');
  const [address, setAddress] = useState('');
  const [contactEmail, setContactEmail] = useState('');
  const [roomsPerFloor, setRoomsPerFloor] = useState(10);
  const [types, setTypes] = useState<RoomTypeDraft[]>([
    { code: 'STD', name: 'Doble Estándar', maxOccupancy: 2, totalRooms: 20, basePriceCents: 12000 }
  ]);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  function updateType(index: number, patch: Partial<RoomTypeDraft>) {
    setTypes((prev) => prev.map((rt, i) => (i === index ? { ...rt, ...patch } : rt)));
  }

  async function create() {
    setBusy(true);
    setError(null);
    try {
      await api('/v1/core-pms/onboarding', {
        method: 'POST',
        body: JSON.stringify({
          name,
          currency: 'EUR',
          taxId: taxId || undefined,
          address: address || undefined,
          city: city || undefined,
          contactEmail: contactEmail || undefined,
          roomsPerFloor,
          roomTypes: types.map((rt) => ({ ...rt }))
        })
      });
      setNotice(t('created'));
      setStep(1);
      onCreated();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div>
      <h2>{t('onboarding')}</h2>
      <p className="muted">
        {t('step')} {step}/3
      </p>
      {notice && <p className="notice">{notice}</p>}
      {error && <p className="error">{error}</p>}

      {step === 1 && (
        <section className="folio">
          <label>
            {t('hotelName')}
            <input value={name} onChange={(e) => setName(e.target.value)} required />
          </label>
          <label>
            {t('city')}
            <input value={city} onChange={(e) => setCity(e.target.value)} />
          </label>
          <label>
            {t('taxId')}
            <input value={taxId} onChange={(e) => setTaxId(e.target.value.toUpperCase())} placeholder="B12345678" />
          </label>
          <label>
            {t('address')}
            <input value={address} onChange={(e) => setAddress(e.target.value)} />
          </label>
          <label>
            {t('contactEmail')}
            <input type="email" value={contactEmail} onChange={(e) => setContactEmail(e.target.value)} />
          </label>
          <label>
            Hab. por planta
            <input type="number" min={1} max={40} value={roomsPerFloor} onChange={(e) => setRoomsPerFloor(Number(e.target.value))} />
          </label>
          <button onClick={() => (name ? setStep(2) : setError(t('hotelName')))}>{t('next')}</button>
        </section>
      )}

      {step === 2 && (
        <section className="folio">
          <h3>{t('roomTypes')}</h3>
          {types.map((rt, i) => (
            <div key={i} className="rt-row">
              <input placeholder={t('code')} value={rt.code} onChange={(e) => updateType(i, { code: e.target.value.toUpperCase() })} />
              <input placeholder={t('name')} value={rt.name} onChange={(e) => updateType(i, { name: e.target.value })} />
              <input type="number" min={1} value={rt.maxOccupancy} onChange={(e) => updateType(i, { maxOccupancy: Number(e.target.value) })} />
              <input type="number" min={1} value={rt.totalRooms} onChange={(e) => updateType(i, { totalRooms: Number(e.target.value) })} />
              <input type="number" min={0} value={rt.basePriceCents / 100} onChange={(e) => updateType(i, { basePriceCents: Math.round(Number(e.target.value) * 100) })} />
              {types.length > 1 && <button onClick={() => setTypes(types.filter((_, j) => j !== i))}>✕</button>}
            </div>
          ))}
          <button onClick={() => setTypes([...types, emptyDraft()])}>+ {t('roomTypes')}</button>
          <div>
            <button onClick={() => setStep(1)}>{t('back')}</button>
            <button onClick={() => setStep(3)}>{t('next')}</button>
          </div>
        </section>
      )}

      {step === 3 && (
        <section className="folio">
          <h3>{t('review')}</h3>
          <p>
            <strong>{name}</strong> — {city} ({taxId || 'sin CIF'})
          </p>
          <table>
            <thead>
              <tr>
                <th>{t('code')}</th>
                <th>{t('name')}</th>
                <th>{t('maxOccupancy')}</th>
                <th>{t('totalRooms')}</th>
                <th>{t('basePrice')}</th>
              </tr>
            </thead>
            <tbody>
              {types.map((rt, i) => (
                <tr key={i}>
                  <td>{rt.code}</td>
                  <td>{rt.name}</td>
                  <td>{rt.maxOccupancy}</td>
                  <td>{rt.totalRooms}</td>
                  <td>{(rt.basePriceCents / 100).toFixed(2)}</td>
                </tr>
              ))}
            </tbody>
          </table>
          <div>
            <button onClick={() => setStep(2)}>{t('back')}</button>
            <button onClick={create} disabled={busy || !name}>
              {t('create')}
            </button>
          </div>
        </section>
      )}
    </div>
  );
}
