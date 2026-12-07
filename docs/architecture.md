# Arquitectura de la Suite Hotelera

## Visión

Suite modular e interconectada orientada al mercado hotelero español (destino
inicial: Barcelona), donde la regulación local (IEET, SES.Hospedajes, factura
electrónica, registro de viajeros) es un diferenciador competitivo frente a
los PMS internacionales.

## Principios

1. **API-first**: cada módulo expone REST/JSON documentado; el PMS es la fuente
   de verdad de inventario y disponibilidad.
2. **Un solo dueño por dato**: disponibilidad (PMS), huésped (CRM), tarifa (RMS),
   folio (PMS). Nadie duplica.
3. **Event-driven**: los eventos de dominio (`reservation.created`,
   `reservation.checked_in`, `charge.posted`, ...) se registran hoy en un outbox
   (`events`) y migrarán a un bus (RabbitMQ/Kafka) sin cambiar los contratos.
4. **Multi-propiedad desde el día uno**: todo se modela por `hotel_id` para
   crecer de hotel independiente a cadena sin migraciones traumáticas.
5. **Cumplimiento nativo**: RGPD, PCI DSS y normativa española como diseño, no parche.
6. **Importes en céntimos enteros** y fechas `YYYY-MM-DD` UTC.

## Servicios actuales (Fase 1)

| Servicio | Puerto | Responsabilidad |
|---|---|---|
| `core-pms` | 3001 | Hoteles, tipos de habitación, habitaciones, tarifas, huéspedes, reservas, check-in/out, cargos, disponibilidad, outbox de eventos |
| `booking-engine` | 3002 | Cotización pública y reserva directa (canal `direct`) |
| `channel-manager` | 3003 | Ingesta de webhooks de OTAs, deduplicación, creación de reservas externas |
| `packages/shared` | — | Tipos, eventos, reglas puras de pricing y disponibilidad |

## Contratos clave

- `POST /hotels/:hotelId/reservations` valida ocupación máxima, existencia de
  huésped y disponibilidad noche a noche antes de confirmar (409 si no hay).
- `GET /hotels/:hotelId/availability?from&to` devuelve disponibilidad nocturna
  por tipo de habitación; es la API que consumen booking-engine y futuros RMS.
- `POST /webhooks/:channelId/bookings` (channel-manager) deduplica por
  `externalCode` y crea la reserva con el canal OTA correspondiente.
- Estados de reserva: `pending | confirmed | checked_in | checked_out | cancelled`.

## Roadmap de fases

### Fase 2 — Distribución y revenue
- `revenue-rms`: pricing dinámico por demanda, pickup y ocupación.
- `revenue-shopper`: rate shopping del compset.
- `distribute-crs`: grupos, GDS, tarifas corporativas.
- `payments`: PSP (Redsys/Stripe/Adyen), tokenización, conciliación OTA.

### Fase 3 — Operaciones
- `ops-housekeeping` (consume `reservation.checked_out` → tarea de limpieza).
- `ops-maintenance` (CMMS), `ops-fb-pos` (cargo directo a folio vía `charge.posted`),
  `ops-inventory-fb`, `ops-spa-activities`, `ops-events` (MICE).

### Fase 4 — Experiencia de huésped
- `guest-crm`, `guest-messaging` (WhatsApp), `guest-checkin-digital` (OCR de
  documentos → SES.Hospedajes), `guest-upselling`, `guest-reputation`, `loyalty`.

### Fase 5 — Corporate, fiscal e infraestructura
- `fin-erp` (USALI), `fin-invoicing` (Facturae/Verifactu), `fin-taxes` (IEET),
  `compliance-travellers` (SES.Hospedajes + registro Generalitat), `hr-core`,
  `bi-analytics` (RevPAR, ADR, GOPPAR), `integrations-hub`.

### Fase 6 — Infraestructura física
- `iot-bms` (energía/ESG), `iot-locks` (mobile key), `infra-network` (Wi-Fi).

## Migración al bus de eventos

El outbox actual ya escribe eventos inmutables con `id`, `type`, `payload`,
`occurred_at`. La migración prevista: un relay lee `events` no publicados y los
publica al bus con garantía at-least-once; los consumidores (housekeeping, CRM,
mensajería, BI) se registran por tipo de evento. Los contratos en
`packages/shared/src/events.ts` no cambian.

## Seguridad

- `PMS_API_KEY` opcional entre servicios (cabecera `x-api-key`); migración
  prevista a mTLS/JWT de servicio a servicio.
- Ningún dato de tarjeta atraviesa la suite: los pagos vivirán en el módulo
  `payments` con tokenización del PSP (alcance PCI reducido).
- Datos personales: minimización por módulo y borrado RGPD vía CRM (Fase 4).
