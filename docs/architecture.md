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

## Servicios (Fases 1-6 implementadas)

| Servicio | Puerto | Responsabilidad |
|---|---|---|
| `core-pms` | 3001 | Hoteles, tipos de habitación, habitaciones, tarifas, huéspedes, reservas, check-in/out, cargos, disponibilidad, outbox de eventos |
| `booking-engine` | 3002 | Cotización pública y reserva directa (canal `direct`) |
| `channel-manager` | 3003 | Ingesta de webhooks de OTAs, deduplicación, creación de reservas externas |
| `revenue` | 3004 | RMS (uplift por ocupación + ajuste compset), rate shopping, CRS corporativo (cuentas, bloques, pickup) |
| `payments` | 3005 | Intents de pago con ciclo completo y remesas OTA con comisión |
| `ops` | 3006 | Housekeeping (tarea auto en `reservation.checked_out`, `PATCH /rooms/:id/status` al completar) y CMMS |
| `fnb` | 3007 | POS (outlets, menús, pedidos cerrados a folio), recetas/escandallos, inventario |
| `leisure` | 3008 | Spa (citas con anticolisión y cargo) y eventos MICE (leads, opciones, confirmaciones) |
| `crm` | 3009 | Perfiles auto (`reservation.created`), loyalty por `charge.posted` (1 pt / 10 EUR), segmentos, reseñas, upselling |
| `messaging` | 3010 | Plantillas con `triggerEvent` y render `{{vars}}`; envío manual y automático |
| `checkin` | 3011 | Check-in digital con token, payload SES.Hospedajes, check-in en PMS, mobile keys |
| `finance` | 3012 | Diario USALI + P&L/GOP; facturas con huella Verifactu encadenada, Facturae XML, IEET |
| `hr` | 3013 | Empleados, turnos, fichajes con horas trabajadas |
| `bi` | 3014 | KPIs por noche y canal (ocupación, ADR, RevPAR), export INE CSV |
| `hub` | 3015 | API keys, suscripciones `eventType`/`*`, delivery log con estado y POST saliente |
| `infra` | 3016 | Sensor readings + reporte energético/ESG, vouchers Wi-Fi, lock events |
| `gateway` | 3017 | API Gateway: login JWT (scrypt), usuarios/roles, proxy reverso a los 17 servicios, auditoría RGPD |
| `dw` | 3018 | Data warehouse: hechos de reservas/cargos/sensores, ETL on-demand, dashboards reservas + ESG |
| `packages/shared` | — | Tipos, eventos, pricing, disponibilidad, IEET, KPIs, Verifactu/USALI |
| `packages/service-kit` | — | Db + migraciones automáticas al arrancar, runService (Swagger `/docs`, métricas `/metrics`, logs pino, `x-request-id`), PmsClient, OutboxPoller, JWT, caché (memoria/Redis), backoff |

## Aplicaciones (`apps/`)

- `apps/admin` — panel React+Vite (dashboard KPIs/alertas, recepción, housekeeping, P&L) con login JWT contra el gateway.
- `apps/widget` — widget de reserva embebible multi-propiedad para la web del hotel.
- `apps/guest` — check-in digital por token con OCR opcional y mobile key/PIN.

## Contratos clave

- `POST /hotels/:hotelId/reservations` valida ocupación máxima, existencia de
  huésped y disponibilidad noche a noche antes de confirmar (409 si no hay).
- `GET /hotels/:hotelId/availability?from&to` devuelve disponibilidad nocturna
  por tipo de habitación; es la API que consumen booking-engine y futuros RMS.
- `POST /webhooks/:channelId/bookings` (channel-manager) deduplica por
  `externalCode` y crea la reserva con el canal OTA correspondiente.
- Estados de reserva: `pending | confirmed | checked_in | checked_out | cancelled`.

## Roadmap de fases — implementado

### ✅ Fase 2 — Distribución y revenue (`revenue`, `payments`)
- RMS: recomendaciones por ocupación nocturna + índice de compset; `apply` actualiza
  la tarifa en el PMS y audita la aplicación.
- Rate shopping: altas de tarifas competidoras e índice de mercado por hotel.
- CRS: cuentas corporativas con tarifa y descuento, bloques por fecha con pickup.
- Pagos: intents `requires_payment → authorized → captured → refunded` (parcial);
  el capture publica cargo en el folio; remesas OTA con comisión y neto.

### ✅ Fase 3 — Operaciones (`ops`, `fnb`, `leisure`)
- Housekeeping: `reservation.checked_out` → tarea `departure_clean` automática;
  al completar, la habitación pasa a `clean` en el PMS.
- Mantenimiento: órdenes de trabajo (open → in_progress → done) y planes preventivos.
- F&B: outlets, menús, pedidos por líneas con total transaccional; al cerrar, cargo a folio;
  recetas con escandallo desde último coste de compra; inventario con niveles.
- Leisure: citas de spa con anticolisión y cargo al completar; espacios, leads y
  reservas de eventos MICE (option → confirmed con total salón + menú × pax).

### ✅ Fase 4 — Experiencia de huésped (`crm`, `messaging`, `checkin`)
- CRM: perfil + cuenta loyalty automáticos desde `reservation.created`; puntos por
  `charge.posted` (1 punto / 10 EUR); segmentos, reseñas con respuesta y resumen.
- Upselling: ofertas por reserva; al aceptar, cargo al folio.
- Mensajería: plantillas con `triggerEvent` (creación/check-in/check-out), render
  de variables y envío manual; historial por reserva y por hotel.
- Check-in digital: token por reserva, datos de documento, payload SES.Hospedajes,
  check-in automático en el PMS, libro de viajeros y mobile keys (PIN 6 dígitos
  con caducidad a las 12:00 del día de salida).

### ✅ Fase 5 — Finanzas, RRHH y BI (`finance`, `hr`, `bi`)
- Finance: diario USALI por departamento; P&L con GOP; facturas con base + IVA 10%
  + IEET (tabla por categoría), huella Verifactu encadenada (SHA-256 de
  `prev|id|nif|fecha|base`) y Facturae XML.
- HR: empleados, turnos, fichajes con horas por rango de fechas.
- BI: ocupación, ADR, RevPAR por noche y canal desde el PMS; export INE en CSV.

### ✅ Fase 6 — Hub e infraestructura (`hub`, `infra`)
- Hub: API keys, suscripciones webhooks (por tipo o `*`), entrega POST saliente
  con log de estado; consumidor wildcard del outbox del PMS.
- Infra: lecturas de sensores (energía, agua, CO2, presencia) con reporte
  energético/ESG agregado; vouchers Wi-Fi con ciclo de vida y eventos de cerraduras.


### ✅ Fase 7 — Plataforma, producto e inteligencia

- **API Gateway (gateway, 3017)**: login con usuarios scrypt + JWT HS256, roles
  recepcion < go < direccion, proxy reverso /v1/{servicio}/* a los 17 servicios,
  auditoría RGPD de accesos a crm/(profiles|loyalty) (tabla rgpd_access_log,
  consulta solo para direccion).
- **Producto y UX**: apps/admin (dashboard KPIs + SVG pickup + alertas RevPAR,
  recepción con folios, housekeeping, finanzas P&L), apps/widget (reserva
  embebible multi-propiedad), apps/guest (check-in digital con OCR opcional de
  DNI/pasaporte vía tesseract.js y parse MRZ, mobile key/PIN).
- **Observabilidad**: logs estructurados pino, métricas Prometheus (/metrics con
  prom-client), Swagger/OpenAPI por servicio (/docs), correlación x-request-id
  (acepta traceparent; stub listo para OTLP/OpenTelemetry futuro).
- **Rendimiento**: caché de /quote (booking-engine, TTL 30s) y KPIs BI (TTL 60s)
  con createCache() — memoria por defecto, Redis con REDIS_URL; webhooks del
  hub con reintentos automáticos y backoff exponencial (next_retry_at, máx. 5
  intentos) vía /deliveries/run.
- **Inteligencia**: forecasting de demanda por estacionalidad semanal (medias
  móviles + factores por día de semana) que alimenta el RMS; restricciones
  tarifarias (min. estancia, closed-to-arrival) y overbooking calculado sobre
  historial de no-shows; data warehouse (dw) con hechos de reservas, cargos y
  sensores + dashboards de reservas por canal/estado y ESG energético.
- **RGPD activo**: registro de consentimientos por finalidad, exportación de datos
  del huésped (GET /profiles/:id/export), anonimización automática de perfiles
  inactivos (POST /admin/anonymize?inactiveYears=N) y borrado ya existente.
- **Bus de eventos opcional**: con `AMQP_URL` el hub publica el outbox del PMS a un
  exchange tópico de RabbitMQ (`sistema.events`, routing key = tipo de evento,
  at-least-once, mensajes persistentes); sin RabbitMQ sigue funcionando el polling.
- **Observabilidad completa**: Prometheus scrapea `/metrics` de los 18 servicios y
  Grafana viene preprovisionado (datasource + dashboard de req/s, errores 5xx y
  latencia p95). El gateway añade CORS y rate-limit global (300 req/min).
- **Panel de Ingresos**: la app admin añade forecast de ocupación a 30 días, curva
  de precios vs compset (nuevo endpoint `GET /compset/:hotelId/curve` en revenue,
  expuesto por BI en `GET /hotels/:hotelId/compset`) y pickup de reservas
  (`GET /hotels/:hotelId/pickup`).
- **Calidad**: tests de integración por servicio (core-pms, crm, gateway) con
  fastify.inject + Postgres real, contract tests de PmsClient, cobertura con
  node --test --experimental-test-coverage en CI, migraciones automáticas al
  arrancar y docker-compose.prod.yml con Caddy TLS + Redis persistente.

## Traspaso de clientes entre hoteles

Flujo "walk" entre hoteles hermanos, como en una cadena real:

- `POST /reservations/:code/transfer` (core-pms) con `targetHotelId`, opcionalmente
  `roomTypeId`/`ratePlanId`; si no se indican, mapea la categoría por código
  (STD → STD) y aplica la tarifa más económica del destino.
- Requiere `rgpdConsent: true` y registra base legal (`consent | contract |
  legitimate_interest`), texto de consentimiento y usuario solicitante
  (cabecera `x-user-id`) en la tabla de auditoría `reservation_transfers`:
  mover datos personales entre hoteles (posibles entidades legales distintas)
  exige base legal y rastro auditable.
- Dentro de una transacción: copia/reesponde el huésped en el hotel destino
  (dedupe por email), crea la reserva re-precada con las tarifas destino
  (respetando min-stay y closed-to-arrival), traslada los cargos del folio y
  marca la reserva origen como `transferred` (no cuenta como cancelación ni
  bloquea disponibilidad).
- `GET /guests/search?q=` (core-pms): busca clientes por nombre, email o teléfono
  en **todos los hoteles** de la cadena, devolviendo el hotel de origen; es la
  base del buscador global de Recepción.
- En `apps/admin` (Recepción): buscador global de clientes (con salto al hotel de
  origen) y formulario de traspaso en el folio (hotel destino, motivo y checkbox
  obligatorio de consentimiento RGPD).
- Publica `reservation.transferred`: el CRM crea el perfil en el destino, copia
  VIP/preferencias y **traslada el saldo de loyalty** (ledger con salidas y
  entradas), para que los puntos sigan al huésped como en un programa de cadena.

## Pendiente — integraciones reales (roadmap)

- Pagos reales: Redsys (imprescindible en España) y/o Stripe/Adyen con tokenización,
  3-D Secure y conciliación de remesas (hoy el PSP es mock).
- Verifactu real: envío a AEAT con certificado electrónico, sellado de tiempo y
  respuesta oficial (hoy solo huella local encadenada).
- SES.Hospedajes / Ertzaintza-Mossos: envío real del libro de viajeros por
  web service (hoy se genera el payload).
- Mensajería real: WhatsApp Business API (Meta Cloud) + Twilio SMS.
- Distribución: SiteMinder / Booking.com XML, iCal para Airbnb.
- Cerraduras y BMS: ASSA ABLOY, Salto, Zennio/KNX.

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
