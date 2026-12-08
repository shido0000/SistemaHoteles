import { useCallback, useEffect, useState } from 'react';
import { api } from '../api';
import { t } from '../i18n';

interface Invoice {
  id: string;
  number: string;
  series: string;
  kind: string;
  status: string;
  reservation_code: string;
  issued_at: string;
  base_cents: number;
  iva_cents: number;
  ieet_cents: number;
  total_cents: number;
}

function euros(cents: number): string {
  return `${(cents / 100).toFixed(2)} €`;
}

export function Facturas({ hotels, hotelId }: { hotels: Array<{ id: string; name: string }>; hotelId: string }) {
  const [invoices, setInvoices] = useState<Invoice[]>([]);
  const [reservationCode, setReservationCode] = useState('');
  const [issuerNif, setIssuerNif] = useState('');
  const [series, setSeries] = useState('F');
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    if (!hotelId) return;
    try {
      setInvoices(await api<Invoice[]>(`/v1/finance/hotels/${hotelId}/invoices`));
    } catch (err) {
      setError((err as Error).message);
    }
  }, [hotelId]);

  useEffect(() => {
    load();
  }, [load]);

  async function issue() {
    setError(null);
    setNotice(null);
    try {
      const invoice = await api<Invoice>('/v1/finance/invoices', {
        method: 'POST',
        body: JSON.stringify({ reservationCode, issuerNif, series })
      });
      setNotice(`Factura ${invoice.number} emitida (${euros(invoice.total_cents)})`);
      setReservationCode('');
      await load();
    } catch (err) {
      setError((err as Error).message);
    }
  }

  async function rectify(invoice: Invoice) {
    setError(null);
    const reason = prompt('Motivo de la rectificación:');
    if (!reason) return;
    try {
      await api(`/v1/finance/invoices/${invoice.id}/rectifications`, {
        method: 'POST',
        body: JSON.stringify({ reason })
      });
      setNotice(`Factura ${invoice.number} rectificada`);
      await load();
    } catch (err) {
      setError((err as Error).message);
    }
  }

  return (
    <div>
      <h2>{t('facturas')}</h2>
      {!hotelId && hotels.length === 0 && <p className="muted">Crea primero un hotel en {t('onboarding')}.</p>}
      {notice && <p className="notice">{notice}</p>}
      {error && <p className="error">{error}</p>}

      <section className="folio">
        <h3>{t('issueInvoice')}</h3>
        <label>
          {t('reservationCode')}
          <input value={reservationCode} onChange={(e) => setReservationCode(e.target.value.toUpperCase())} placeholder="RES-XXXX" />
        </label>
        <label>
          {t('issuerNif')}
          <input value={issuerNif} onChange={(e) => setIssuerNif(e.target.value.toUpperCase())} placeholder="B12345678" />
        </label>
        <label>
          {t('series')}
          <input value={series} onChange={(e) => setSeries(e.target.value.toUpperCase())} />
        </label>
        <button onClick={issue} disabled={!reservationCode || !/^[A-Z0-9]{9}$/.test(issuerNif)}>
          {t('issueInvoice')}
        </button>
      </section>

      <table>
        <thead>
          <tr>
            <th>{t('number')}</th>
            <th>{t('kind')}</th>
            <th>{t('status')}</th>
            <th>{t('reservationCode')}</th>
            <th>{t('issuedAt')}</th>
            <th>Base</th>
            <th>IVA</th>
            <th>IEET</th>
            <th>{t('total')}</th>
            <th>{t('actions')}</th>
          </tr>
        </thead>
        <tbody>
          {invoices.map((inv) => (
            <tr key={inv.id}>
              <td>{inv.number}</td>
              <td>{inv.kind}</td>
              <td>{inv.status}</td>
              <td>{inv.reservation_code}</td>
              <td>{inv.issued_at?.slice(0, 10)}</td>
              <td>{euros(inv.base_cents)}</td>
              <td>{euros(inv.iva_cents)}</td>
              <td>{euros(inv.ieet_cents)}</td>
              <td>{euros(inv.total_cents)}</td>
              <td>
                {inv.kind === 'invoice' && inv.status === 'issued' && (
                  <button onClick={() => rectify(inv)}>{t('rectify')}</button>
                )}
                <a href={`/v1/finance/invoices/${inv.id}/print`} target="_blank" rel="noreferrer">
                  {t('print')}
                </a>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
