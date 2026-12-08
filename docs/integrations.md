# Integraciones reales (bloque 1) — modo simulación → producción

Todos los conectores del bloque 1 implementan el **protocolo real** de su proveedor y
arrancan en **modo simulación** cuando no hay credenciales configuradas. Al añadir las
variables de entorno correspondientes y reiniciar el servicio, el mismo código pasa a
hablar con el proveedor real. Ningún cambio de código es necesario para el paso a producción.

| Conector | Servicio | Endpoints | Variables de entorno (producción) | Modo simulación |
|---|---|---|---|---|
| Redsys (SIS) | payments | `POST /intents/:id/redsys/init`, `POST /webhooks/redsys` | `REDSYS_SECRET_KEY` (clave comercial base64, 3DES) | sin `REDSYS_SECRET_KEY` → 409 con mensaje claro |
| Stripe (PaymentIntents + webhooks) | payments | `POST /intents/:id/stripe/session`, `POST /webhooks/stripe` | `STRIPE_SECRET_KEY`, `STRIPE_WEBHOOK_SECRET` | 409 sin secret key; webhook rechaza firma inválida siempre |
| Verifactu (AEAT SOAP) | finance | `POST /invoices/:id/verifactu/send`, `GET /invoices/:id/verifactu/status` | `VERIFACTU_ENDPOINT`, `VERIFACTU_CERT_PATH`, `VERIFACTU_CERT_KEY_PATH` (mTLS) | CSV `MOCK-<uuid>` con estado `correcto` |
| SES.Hospedajes (Guardia Civil) | checkin | `POST /checkins/:token/ses/submit` (+ envío automático al completar check-in) | `SES_HOSPEDAJES_ENDPOINT`, `SES_HOSPEDAJES_CERT_PATH`, `SES_HOSPEDAJES_CERT_KEY_PATH`, `SES_HOTEL_CODE` | recibo `MOCK-SES-<uuid>` |
| WhatsApp Business (Meta Cloud API) | messaging | `POST /reservations/:code/send` (plantilla canal `whatsapp`) | `WHATSAPP_TOKEN`, `WHATSAPP_PHONE_NUMBER_ID` | estado `sent_mock` |
| Twilio SMS | messaging | `POST /reservations/:code/send` (plantilla canal `sms`) | `TWILIO_ACCOUNT_SID`, `TWILIO_AUTH_TOKEN`, `TWILIO_FROM` | estado `sent_mock` |
| Booking.com XML (AVASTAY/AVA) | channel-manager | `POST /channels/:channelId/push-availability` | `BOOKING_XML_ENDPOINT` | respuesta `mode: mock` con el XML generado |
| Airbnb iCal | channel-manager | `GET /channels/:channelId/ical.ics`, `POST /channels/:channelId/ical/import` | — (protocolo HTTP estándar) | — |
| Salto Space | infra | `POST /rooms/:roomNumber/lock-credential` | `SALTO_SPACE_URL`, `SALTO_API_KEY` | PIN de 6 dígitos con `mode: mock` |
| ASSA ABLOY Visionline | infra | `POST /rooms/:roomNumber/lock-credential` | `ASSA_ABLOY_URL`, `ASSA_ABLOY_API_KEY`, `ASSA_ABLOY_ENDPOINT_ID` | PIN de 6 dígitos con `mode: mock` |
| BMS Zennio/KNX | infra | `POST /rooms/:roomNumber/bms/mode` (`comfort`/`eco`/`unoccupied`/`off`) | `BMS_ENDPOINT` | `mode: mock` sobre `mock-knx` |

## Detalles de protocolo implementados

- **Redsys**: firma oficial `HMAC_SHA256_V1` — clave de operativa derivada con 3DES-ECB
  sobre el número de pedido (`Ds_Order`), HMAC-SHA256 del `Ds_MerchantParameters` en
  base64url; verificación de la notificación con `timingSafeEqual`, idempotencia (una
  notificación repetida no vuelve a capturar) y tratamiento de códigos de respuesta
  (0–99 aprobada). El hosted de Redsys aplica 3-D Secure y se registra en `threeds`.
- **Stripe**: PaymentIntents con `automatic_payment_methods` y metadata de reserva/hotel;
  verificación de firma de webhook (`t=`/`v1=`, HMAC-SHA256 de `${t}.${payload}`) con
  tolerancia de 300 s. `payment_intent.succeeded` captura el intent local y carga el folio.
- **Verifactu**: SOAP `RegFactuSistemaFacturacion` / `RegistroAlta` con `IDFactura`,
  `TipoFactura` (F1/R1), `CuotaTotal`, `ImporteTotal`, `Huella` y **encadenamiento** con la
  huella del registro anterior; cliente mTLS con certificado electrónico; parseo del CSV de
  respuesta de la AEAT.
- **SES.Hospedajes**: XML SCES de parte de comunicación de viajeros con tipo/numero de
  documento, nacionalidad y fechas; envío con certificado mTLS y recibo
  `NumeroComunicacion`.
- **iCal**: exportación `VEVENT` por reserva (UID estable `SH-<code>@sistemahoteles`) e
  importación con dedupe por UID — compatible con el calendario exportable de Airbnb.
- **Booking.com XML**: generación AVASTAY/AVA (disponibilidad, precio, minStay, cierre por
  día) y POST al endpoint del proveedor.
- **Cerraduras**: emisión de credenciales PIN con validez temporal (check-in → check-out)
  registrando el evento en `lock_events`.
- **BMS**: cambio de modo por habitación (KNX/Zennio vía endpoint HTTP) y registro de la
  lectura asociada para los dashboards ESG.

## Webhooks y seguridad

- Los webhooks de Redsys y Stripe validan siempre la firma antes de tocar datos y son
  idempotentes; responden 400 a firmas inválidas y 200 a eventos desconocidos.
- Los pagos capturados por webhook cargan automáticamente el folio del PMS
  (`POST /reservations/:code/payments`) y quedan trazados en `payment_transactions`
  con `provider_ref` (código de autorización Redsys / `pi_` de Stripe).
- Los certificados (`VERIFACTU_CERT_PATH`, `SES_HOSPEDAJES_CERT_PATH`) deben montarse como
  secrets; nunca en el repositorio.
