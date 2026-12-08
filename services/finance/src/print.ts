function eur(cents: number): string {
  return (cents / 100).toFixed(2) + ' EUR';
}

function esc(value: unknown): string {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

export function invoiceHtml(invoice: Record<string, unknown>): string {
  const kind = invoice.kind === 'rectification' ? 'FACTURA RECTIFICATIVA' : 'FACTURA';
  const issuedAt = String(invoice.issued_at ?? '').slice(0, 10);
  return `<!doctype html>
<html lang="es">
<head>
<meta charset="utf-8" />
<title>${esc(invoice.number)}</title>
<style>
  body { font-family: Arial, Helvetica, sans-serif; color: #1a1a1a; margin: 40px; }
  .head { display: flex; justify-content: space-between; border-bottom: 2px solid #1a1a1a; padding-bottom: 12px; }
  h1 { font-size: 20px; margin: 0 0 4px; }
  table { width: 100%; border-collapse: collapse; margin-top: 24px; }
  th, td { border: 1px solid #ccc; padding: 8px; text-align: left; }
  .totals td { border: none; }
  .totals td:last-child { text-align: right; font-weight: bold; }
  @media print { body { margin: 12mm; } }
</style>
</head>
<body onload="window.print()">
  <div class="head">
    <div>
      <h1>${kind} ${esc(invoice.series)}-${esc(invoice.number_seq)}</h1>
      <p>Número: <strong>${esc(invoice.number)}</strong><br />
         Fecha de emisión: ${esc(issuedAt)}<br />
         Reserva: ${esc(invoice.reservation_code)}<br />
         Emisor NIF: ${esc(invoice.issuer_nif)}</p>
    </div>
    <div style="text-align:right">
      <p>Estado: <strong>${esc(invoice.status)}</strong><br />
      Huella Verifactu:<br /><small>${esc(invoice.huella)}</small></p>
    </div>
  </div>
  <table>
    <thead>
      <tr><th>Concepto</th><th>Importe</th></tr>
    </thead>
    <tbody>
      <tr><td>Alojamiento y servicios (base imponible)</td><td>${eur(Number(invoice.base_cents))}</td></tr>
      <tr><td>IVA alojamiento (10%)</td><td>${eur(Number(invoice.iva_cents))}</td></tr>
      <tr><td>IEET / tasa turística</td><td>${eur(Number(invoice.ieet_cents))}</td></tr>
      ${invoice.kind === 'rectification' ? '<tr><td><em>Rectifica la factura original indicada</em></td><td></td></tr>' : ''}
    </tbody>
  </table>
  <table class="totals">
    <tr><td>TOTAL ${invoice.kind === 'rectification' ? 'A ABONAR' : 'FACTURA'}</td><td>${eur(Number(invoice.total_cents))}</td></tr>
  </table>
  <p><small>Registro de facturación Verifactu: huella encadenada; verificación en /invoices/:id/verify. Enviado a la AEAT pendiente de integración con certificado (bloque 1).</small></p>
</body>
</html>`;
}
