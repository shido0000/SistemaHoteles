# SistemaHoteles

Suite hotelera modular para el mercado español (Barcelona/Cataluña): 18 microservicios
Node/TypeScript que se interconectan por API y por eventos de dominio para cubrir
distribución, reservas, revenue, pagos, operaciones, experiencia de huésped,
finanzas, RRHH, BI, integraciones e infraestructura física, con API Gateway con
JWT y roles, data warehouse y aplicaciones web.

## Arquitectura

```
navegador ──► apps/admin (React+Vite) ──┐
huésped ──► apps/guest (check-in web) ──┼──► gateway (:3017, JWT + roles) ──► core-pms (:3001) ──► PostgreSQL
web del hotel ──► apps/widget ──► booking-engine (:3002) ─┘
                                     │         │
                                     │         └── outbox de eventos (tabla `events`)
                                     └── API REST (Fastify), lógica compartida en @sistema/shared

core-pms ── eventos ──► ops/crm/messaging/hub (OutboxPoller) ──► webhooks salientes
revenue/payments/ops/fnb/leisure/crm/messaging/checkin/finance/bi ──► PmsClient ──► core-pms
```

## Servicios (18)

| Servicio | Puerto | Responsabilidad |
|---|---|---|
| `core-pms` | 3001 | Núcleo: hoteles, habitaciones, tarifas, huéspedes, reservas, check-in/out, folio, disponibilidad, outbox de eventos |
| `booking-engine` | 3002 | Motor de reserva directa (cotización y alta con canal `direct`) |
| `channel-manager` | 3003 | Webhooks de OTAs (Booking.com, Expedia, Airbnb), deduplicación y alta en el PMS |
| `revenue` | 3004 | RMS (pricing por ocupación + compset), rate shopping y CRS corporativo (cuentas, bloques, pickup) |
| `payments` | 3005 | Intents de pago (requires_payment → authorized → captured → refunded) y remesas OTA |
| `ops` | 3006 | Housekeeping (tarea automática al checkout) y mantenimiento (CMMS + planes preventivos) |
| `fnb` | 3007 | POS F&B (outlets, menús, pedidos a folio), recetas/escandallos e inventario |
| `leisure` | 3008 | Spa (citas con cargo a folio) y espacios de eventos MICE (leads, options, confirmaciones) |
| `crm` | 3009 | Perfiles auto desde `reservation.created`, segmentos, reseñas, upselling y loyalty |
| `messaging` | 3010 | Plantillas WhatsApp/email/SMS con triggers por eventos y render `{{vars}}` |
| `checkin` | 3011 | Check-in digital (payload SES.Hospedajes), libro de viajeros y mobile keys |
| `finance` | 3012 | Diario USALI, P&L/GOP, facturación Verifactu (huella encadenada), Facturae XML e IEET |
| `hr` | 3013 | Empleados, turnos y fichajes (control horario) |
| `bi` | 3014 | KPIs RevPAR/ADR/ocupación por noche y canal, export INE (CSV) |
| `hub` | 3015 | API keys, suscripciones a webhooks y delivery log con reintento manual |
| `infra` | 3016 | IoT/BMS (sensores energéticos/ESG), vouchers Wi-Fi y eventos de cerraduras |
| `gateway` | 3017 | API Gateway: login JWT (scrypt), usuarios/roles (recepción/GO/dirección), proxy reverso a los 17 servicios y auditoría RGPD de accesos |
| `dw` | 3018 | Data warehouse: hechos de reservas/cargos/sensores, ETL on-demand y dashboards de reservas y ESG |

- **`packages/shared`** — contratos de dominio, eventos, pricing, disponibilidad, IEET, KPIs y Verifactu (funciones puras con tests).
- **`packages/service-kit`** — kit transversal: `Db` con migraciones automáticas al arrancar, `runService` (Fastify + healthz + auth + Swagger `/docs` + métricas `/metrics` + logs pino + `x-request-id`), `PmsClient`, `OutboxPoller`, JWT, caché (memoria/Redis) y backoff.

## Aplicaciones (`apps/`)

| App | Descripción |
|---|---|
| `apps/admin` | Panel de administración (React + Vite): dashboard KPIs + alertas RevPAR, ingresos (forecast, curva compset, pickup), recepción, housekeeping, finanzas P&L; login JWT contra el gateway |
| `apps/widget` | Widget de reserva embebible multi-propiedad (un `<script>` para la web del hotel) |
| `apps/guest` | Web de huésped: check-in digital por token, OCR opcional de documento y mobile key/PIN |

## Requisitos

- Node.js >= 20
- PostgreSQL (local o vía docker-compose)

## Puesta en marcha con Docker

```bash
docker compose up --build
# core-pms http://localhost:3001 ... infra 3016, gateway 3017, dw 3018
# Prometheus :9090 · Grafana :3030 (admin/admin) · Redis :6379
# (todos los puertos 3001-3018 quedan publicados en el host)
```

Bus de eventos opcional (RabbitMQ):

```bash
docker compose --profile bus up -d rabbitmq
export AMQP_URL=amqp://localhost:5672
# el hub publica el outbox del PMS al exchange tópico `sistema.events`
```

Producción (overlay con Caddy TLS + Redis persistente):

```bash
export DOMAIN=hotels.example.com ACME_EMAIL=admin@example.com JWT_SECRET=$(openssl rand -hex 32)
docker compose -f docker-compose.yml -f docker-compose.prod.yml up --build -d
```

## Puesta en marcha local

```bash
npm install
export DATABASE_URL=postgres://sistema:sistema@localhost:5432/sistema_hoteles
npm run build
npm test
npm run dev:pms      # terminal 1 (requiere PostgreSQL en marcha)
npm run dev:booking  # terminal 2
npm run dev:channels # terminal 3
```

Variables de entorno:

| Variable | Servicio | Descripción |
|---|---|---|
| `DATABASE_URL` | todos | Cadena de conexión PostgreSQL (obligatoria) |
| `PMS_BASE_URL` | todos menos core-pms | URL del PMS (por defecto `http://localhost:3001`) |
| `PMS_API_KEY` | todos | Si se define en core-pms, obligatoria como cabecera `x-api-key` en el resto |
| `JWT_SECRET` | gateway | Secreto HS256 para los tokens de login del gateway |
| `REDIS_URL` | opcional | Si se define, la caché de cotizaciones/KPIs usa Redis en vez de memoria |
| `AMQP_URL` | hub | Si se define, publica los eventos del outbox a RabbitMQ (exchange `sistema.events`) |
| `REVENUE_BASE_URL` | bi | URL del servicio revenue para la curva compset (por defecto `http://localhost:3004`) |
| `RATE_LIMIT_MAX` | gateway | Máximo de peticiones por minuto por IP (300 por defecto) |
| `PORT` | todos | Puerto de escucha (3001-3018) |

## Ejemplo de flujo completo

```bash
HOTEL_ID=$(curl -s -X POST localhost:3001/hotels -H 'content-type: application/json' \
  -d '{"name":"Hotel Ciutat Vella"}' | node -pe 'JSON.parse(require("fs").readFileSync(0)).id')

RT_ID=$(curl -s -X POST localhost:3001/hotels/$HOTEL_ID/room-types -H 'content-type: application/json' \
  -d '{"code":"STD","name":"Doble","maxOccupancy":2,"totalRooms":5}' | node -pe 'JSON.parse(require("fs").readFileSync(0)).id')

curl -s -X POST localhost:3001/hotels/$HOTEL_ID/rate-plans -H 'content-type: application/json' \
  -d "{\"roomTypeId\":\"$RT_ID\",\"code\":\"BAR\",\"name\":\"Best Available\",\"basePriceCents\":15000}"

curl -s "localhost:3002/quote?hotelId=$HOTEL_ID&from=2026-04-10&to=2026-04-13"

curl -s -X POST localhost:3002/bookings -H 'content-type: application/json' -d "{
  \"hotelId\": \"$HOTEL_ID\", \"roomTypeId\": \"$RT_ID\",
  \"checkIn\": \"2026-04-10\", \"checkOut\": \"2026-04-13\",
  \"guest\": {\"email\":\"guest@example.com\",\"firstName\":\"Ana\",\"lastName\":\"García\"}
}"
```

## Convenciones

- Importes en **céntimos** (enteros); nunca floats.
- Fechas en `YYYY-MM-DD` (UTC); noches = `[checkIn, checkOut)`.
- Estados de reserva: `pending → confirmed → checked_in → checked_out`, o `cancelled`.
- Disponibilidad: única fuente de verdad en el PMS; el resto de servicios la consultan.
- Eventos de dominio: patrón outbox en la tabla `events` del PMS (base para el bus futuro).

## Verificación

```bash
npm test                      # tests unitarios (funciones puras compartidas)
node scripts/smoke.js         # ciclo de vida PMS
node scripts/smoke-e2e.js     # booking engine + channel manager
node scripts/smoke-phase2.js  # RMS/CRS + pagos
node scripts/smoke-phase3.js  # housekeeping + F&B + spa/MICE
node scripts/smoke-phase4.js  # CRM + mensajería + check-in digital
node scripts/smoke-phase5-6.js# finanzas/RRHH/BI + hub + infra
node scripts/smoke-platform.js# gateway + dw + forecast + backoff + alertas BI
node scripts/smoke-buyer.js   # onboarding + facturación + folio + cadena + CRM + chat + upsells
```

## Demo en 10 minutos (modo comprador)

```bash
# 1. Arranca la plataforma (docker compose up -d o el arranque local de services/*)
# 2. Crea dos hoteles con habitaciones, tarifas, huéspedes, reservas, upsells, P&L y plantillas:
node scripts/seed-demo.js http://localhost:3017 admin@demo.es demo1234
# 3. Entra en apps/admin (npm run dev -w @sistema/admin-app) con admin@demo.es / demo1234
```

Con los datos demo puedes probar el alta de hotel (Onboarding), facturas con serie/rectificativas
(imprimir en PDF desde Facturas), folio con depósitos, panel de Cadena multi-hotel, campañas CRM,
NPS, chat huésped-recepción y upsells desde la app de huésped.

## Roadmap — fases implementadas

1. ✅ Fase 1: núcleo PMS + booking engine + channel manager
2. ✅ Fase 2: RMS + rate shopping + CRS + pagos y remesas OTA
3. ✅ Fase 3: housekeeping + mantenimiento + POS F&B + escandallos + spa + MICE
4. ✅ Fase 4: CRM + loyalty + upselling + mensajería + check-in digital (SES.Hospedajes) + mobile keys
5. ✅ Fase 5: USALI + Verifactu/Facturae + IEET + RRHH + BI (RevPAR/ADR/INE)
6. ✅ Fase 6: hub de integraciones (webhooks) + IoT/BMS + Wi-Fi + cerraduras
7.5 ✅ Traspaso entre hoteles: `POST /reservations/:code/transfer` mueve huésped y reserva a un hotel hermano (valida disponibilidad, mapea la categoría de habitación por código, re-precia con las tarifas destino, traslada el folio) con **consentimiento RGPD obligatorio** (`rgpdConsent`), base legal registrada y auditoría en `reservation_transfers`; el loyalty sigue al huésped y el evento `reservation.transferred` notifica a CRM/mensajería.
7.6 ✅ Buscador de clientes entre hoteles: `GET /guests/search?q=` (nombre/email/teléfono, con hotel de origen) y en Recepción: búsqueda global, y traspaso de reserva a hotel hermano con checkbox de consentimiento RGPD.
8. ✅ Fase 7 — Plataforma y producto: API Gateway (JWT/roles/auditoría RGPD, CORS, rate-limit), apps admin (con página de Ingresos: forecast/compset/pickup)/widget/huésped, Swagger por servicio, Prometheus + Grafana + pino + `x-request-id`, caché de cotizaciones, bus de eventos opcional (RabbitMQ) + backoff en webhooks, forecast de demanda + restricciones + overbooking, data warehouse + dashboards ESG, RGPD activo (consentimientos/export/anonimización), tests de integración y de contrato
9. ✅ Ronda 1 comprador: onboarding wizard (`POST /onboarding` genera hotel + tipos + habitaciones + tarifas BAR en una transacción), seed de demo (`scripts/seed-demo.js`), facturación legal española con **series correlativas** (`F-2025-000001`), **rectificativas** negativas con huella encadenada y vista imprimible HTML (`/invoices/:id/print`), importador CSV de clientes y reservas desde otros PMS (con dedupe por email y validación de disponibilidad), i18n ES/EN + CSS responsive móvil en admin, y docs de [seguridad](docs/security.md), [backups/DR](docs/backup-dr.md), [SLA/soporte](docs/sla-support.md) y [pricing](docs/pricing.md).
10. ✅ Ronda 2: depósitos y prepagos (`POST /deposits` cobra con PSP mock, registra el pago en el folio, permite devoluciones parciales; balance en `GET /reservations/:code/folio`), BI consolidado de cadena (`GET /chain/kpis` con comparativa por hotel), chat huésped–recepción (`/reservations/:code/chat` en messaging) y upsells con cargo al folio desde la app de huésped (`/hotels/:id/upsells`), campañas CRM por segmento con filtro de consentimiento marketing + encuestas NPS (`/surveys/nps`, `GET /hotels/:id/nps`).
11. ✅ Ronda 3: mantenimiento preventivo ejecutable (`POST /hotels/:id/preventive-plans/run` genera órdenes de trabajo y reprograma), cliente global de cadena (`parties` + `GET /parties/:id` con estancias de toda la cadena, loyalty consolidado `GET /loyalty/consolidated?email=`), y PWA del panel (manifest + service worker).

12. ✅ Bloque 1 — integraciones reales (protocolo completo, activables por variables de entorno con modo simulación): [docs/integrations.md](docs/integrations.md)
    - **Pagos**: Redsys con firma oficial `HMAC_SHA256_V1` (derivación 3DES del pedido), notificaciones verificadas e idempotentes, 3-D Secure (hosted) y captura automática al folio; Stripe PaymentIntents con webhooks firmados (tolerancia 300 s).
    - **Fiscal**: Verifactu real (SOAP `RegFactuSistemaFacturacion`, encadenamiento de huellas, mTLS con certificado AEAT) y SES.Hospedajes (XML SCES con certificado, recibo `NumeroComunicacion`).
    - **Mensajería**: WhatsApp Business Cloud API y Twilio SMS reales al enviar plantillas (`sent` vs `sent_mock`).
    - **Distribución**: iCal de Airbnb (export/import con dedupe por UID) y push de disponibilidad Booking.com XML (AVASTAY/AVA).
    - **Cerraduras/BMS**: Salto Space y ASSA ABLOY (credenciales PIN temporales), BMS Zennio/KNX (modos comfort/eco/unoccupied/off).

13. ✅ Rondas A-C: night audit con no-shows y fee (`POST /hotels/:id/night-audit/run`), políticas de cancelación flexible/moderada/estricta con penalización al folio, WhatsApp inbound → chat unificado con unread, roles granulares + 2FA TOTP en el gateway (página Usuarios), bóveda de tarjetas tokenizada, pickup snapshots en el DW, informes programados, i18n ES/EN en app de huésped y widget, promocodes + gift vouchers en el booking engine y firma digital del registro de viajeros.
14. ✅ Ronda D — comercial y operaciones: **tape chart** (`GET /hotels/:id/tape-chart` rooms × días), **asignación de habitaciones** (`POST /reservations/:code/assign-room` con control de solapes y estados de habitación `POST /rooms/:id/status`), **bloques grupales MICE** con rooming list, cuota, cutoff y release (`/group-blocks`), **lista de espera** pública con conversión a reserva cuando hay disponibilidad (`/waitlist`), promocodes desde el widget, y páginas admin **Comercial** (promos + waitlist + bloques) y **Auditoría** (night audit + informe diario).

15. ✅ Ronda E — grupos y cuentas corporativas: **cuentas corporativas** con tarifa negociada por descuento (`/hotels/:id/corporate-accounts`), **línea de crédito** con control de exposición al crear la reserva (409 al superar el límite), **master folio de grupo** (`/group-blocks/:id/master-folio` con cargos manuales, traspaso del folio individual al checkout con `routeToMaster` y cobros parciales), **aging de cuentas por cobrar** por tramos 0-30/31-60/61-90/90+ (`/hotels/:id/corporate/ar-aging`), **auto-release de bloques** caducados por cutoff (`/hotels/:id/group-blocks/auto-release`) y **compras** en F&B: proveedores, órdenes de compra con líneas y recepción de mercancía que actualiza el stock (`/purchase-orders/:id/receive`). Sección de cuentas corporativas con aging en la página admin Comercial.

16. ✅ Ronda F — operación de recepción y pricing: **calendario tarifario por fecha** (`/hotels/:id/rate-calendar` con días de la semana y upsert por fecha) que precio el widget y las reservas por noche (temporadas y fines de semana), **room move** con trazabilidad y habitaciones (`POST /reservations/:code/room-move`, la habitación anterior queda sucia), **peticiones de huésped** con SLA y eventos (`/reservations/:code/requests`), **objetos perdidos** con custodia, devolución y fecha límite de retención (`/lost-and-found`) y **cierre de caja Z** diario con totales por método, arqueo con desviación y número secuencial (`/hotels/:id/cash-close`). Secciones de peticiones y objetos perdidos en la página admin Recepción.

17. ✅ Ronda G — control de gestión: **presupuestos** por mes y departamento USALI con upsert (`/hotels/:id/budgets`) e informe **presupuesto vs real** con desviaciones desde el diario contable (`/hotels/:id/budget-vs-actual`), **registro de activos** con amortización de compra, garantía, historial de órdenes de trabajo y coste acumulado de mantenimiento (`/hotels/:id/assets`), y **comisiones OTA**: % de comisión por canal, registro de reservas OTA con importe y comisión en el webhook, informe por canal (`/channels/:id/commissions`) y actualización de comisión (`PATCH /channels/:id`). Sección de presupuesto vs real en la página admin Finanzas.

18. ✅ Ronda H — multi-propiedad y control de stocks: **búsqueda de disponibilidad de cadena** (`GET /chain/availability` con filtro por ciudad, disponibilidad mínima por noche y precio desde por tipo), **journeys de mensajería** pre-arrival/post-checkout con plantillas, ejecución manual por fecha y dedupe de envíos (`/hotels/:id/journeys` + `/run`), **par levels de stock** con upsert (`/hotels/:id/stock/par-levels`) y **alertas de reposición** con déficit ordenado (`/hotels/:id/stock/alerts`, incluye ingredientes sin movimientos), y **productividad de housekeeping** por camarero con tareas completadas, pendientes y minutos medios (`/hotels/:id/housekeeping/productivity`). Búsqueda de disponibilidad de cadena en la página admin Cadena.

19. ✅ Ronda I — distribución avanzada: **push de tarifas (ARI) por canal** con upsert por fecha/tipo y precio de venta inflado por la comisión del OTA (`POST /channels/:id/push-rates` + historial en `/channels/:id/rate-pushes`), **stop-sell por canal y rango de fechas** (`POST /channels/:id/stop-sell` con close/open; el push de disponibilidad fuerza disponible 0 y cerrado en las fechas cerradas, visible en `closedByStopSell`), e **informe de paridad tarifaria** (`GET /parity?hotelId&from&to`): compara el precio directo del calendario tarifario con el precio de venta por canal y lista las infracciones donde el OTA vende por debajo del directo. Sección de paridad de tarifas en la página admin Comercial.

20. ✅ Ronda J — fiscalidad española: **modelo 303** trimestral (`GET /hotels/:id/iva/303?year&quarter`) con casillas 01/03 (base imponible y cuota repercutida al 10 %), neto de rectificativas, desglose por serie, recuento de facturas y **retenciones de IEET** para el modelo 216; **libro registro de facturas emitidas en CSV** (`GET /hotels/:id/iva/303/:year/:quarter/export`) con serie, número, fecha, reserva, tipo, base, IVA y total; y **cierre de ejercicio** (`GET /hotels/:id/fiscal-close?year`) con P&L USALI por departamento, GOP, e IVA facturado por trimestre. Las facturas rectificadas computan junto a su rectificativa (no se pierden del trimestre). Sección Modelo 303 con selector de trimestre y descarga CSV en la página admin Finanzas.

21. ✅ Ronda K — autonomía del huésped y fiscalidad completa: **cotización de cancelación** (`GET /reservations/:code/cancellation-quote` con política del rate plan, días para la llegada, % y € de penalización, importe a reembolsar), **cancelación self-service verificada por email** (`POST /reservations/:code/cancel-self`; 403 si el email no coincide con el huésped, compara case-insensitive; aplica la misma penalización y cobro al folio que la cancelación de recepción) y **modelo 216** de IEET (`GET /hotels/:id/ieet/216?year&quarter`) con retenciones netas por categoría de alojamiento. Lógica de penalización unificada entre cotización, cancelación manual y self-service.

22. ✅ Ronda L — fiscalidad anual y automatización operativa: **modelo 347** de operaciones con terceros (`GET /hotels/:id/347?year`; campo `customerNif` opcional en facturas y rectificativas, agregación anual por NIF con umbral legal de 3.005,07 €, solo clientes declarables y exclusión de facturas sin NIF), **autopilot RMS** (`POST /rms/:hotelId/autopilot/run`; aplica las recomendaciones de pricing sobre los rate plans respetando un tope `maxDeltaPct`, registra el histórico en `applied_recommendations` y admite re-ejecución con cap 0% para congelar precios) y **auto-asignación de housekeeping** (`POST /hotels/:hotelId/housekeeping/auto-assign`; reparte las tareas pendientes entre asistentes activos por mínima carga, prioriza high → normal → low y deja todo en `in_progress`).

23. ✅ Ronda M — restricciones de inventario y conversión: **restricciones tarifarias por rango de fechas** (`GET/POST /hotels/:id/restrictions` + `DELETE /restrictions/:id`; MLOS, cierre de llegadas y cierre de salidas por tipo de habitación o para todo el hotel) **aplicadas por el motor de reserva** — el `GET /quote` de booking-engine bloquea estancias que violen min. estancia, llegadas sobre fechas cerradas (CTA) o salidas sobre fechas cerradas (CTD), combinando restricciones de rango con las del rate plan, y devuelve el motivo (`restriction.code`) — y **lista de espera inteligente** (`GET /hotels/:id/waitlist/matches`; calcula la disponibilidad real de cada entrada en espera, con habitaciones libres por tipo o hotel completo). Panel de administración: sección Restricciones en Comercial con alta/baja y columna de disponibilidad en la lista de espera (botón de convertir deshabilitado sin hueco).

24. ✅ Ronda N — fiscalidad anual, cobros anticipados y BI: **modelo 390** resumen anual de IVA (`GET /hotels/:id/iva/390?year` con casillas 01/03 por trimestre, totales anuales, agregación por serie y recuento de facturas/rectificativas, más export CSV `GET /hotels/:id/iva/390/:year/export`), **depósito con enlace de pago en la reserva** (`POST /bookings` de booking-engine acepta `depositPct` y crea el payment intent en payments por el porcentaje del total neto tras descuentos; sin `depositPct` no se crea) y **curva de precios vs compset** en el Dashboard del panel (SVG del precio medio de mercado frente a nuestra tarifa media, junto a la tabla por canal).

25. ✅ Ronda O — control de crédito, cadena y liquidaciones: **dunning automático de cuentas corporativas** (`POST /hotels/:id/corporate/ar-reminders/run` con niveles 1/2/3 según antigüedad de la deuda 31-60/61-90/90+ días, dedupe de recordatorios pendientes, `GET .../ar-reminders` y `POST /corporate/ar-reminders/:id/send`; refactor del AR aging a helper compartido), **posicionamiento en cadena** (`GET /chain/position/:hotelId?from&to` en BI: ranking por RevPAR, puesto del hotel e índice RevPAR frente a la media de la cadena, reutilizando la agregación de `/chain/kpis`) y **liquidación de comisiones OTA** (channel-manager: informe de comisiones con desglose pendiente/liquidado y `POST /channels/:id/commissions/settle` que marca las reservas del período como liquidadas con `settled_at`).

26. ✅ Ronda P — experiencia de huésped y personas: **self check-out con pago del folio** (`GET /reservations/:code/checkout-summary` con desglose total/cargos/pagos/saldo y `POST /reservations/:code/self-checkout` verificado por email del huésped — sin coincidencia, 403; si hay saldo, crea y captura el intent de pago en payments y después hace el check-out en el PMS, dejando la habitación dirty; `paymentsCents` visible en la reserva del PMS) y **gestión de vacaciones y ausencias** en RRHH (migración `002_pto.sql`: 23 días naturales por defecto por empleado; solicitudes `POST /hotels/:id/pto-requests` de tipo vacaciones/baja/permiso con días naturales inclusivos, listado filtrable con datos del empleado, balance `GET /employees/:id/pto-balance` con entitled/taken/pending/remaining por año natural, aprobación con control de saldo — 409 si se superan los días asignados — y rechazo).

## Pendiente — credenciales de producción

Los conectores del bloque 1 ya hablan los protocolos reales; para el paso a producción solo
hace falta configurar credenciales y certificados (ver [docs/integrations.md](docs/integrations.md)):
`REDSYS_SECRET_KEY`, `STRIPE_SECRET_KEY`/`STRIPE_WEBHOOK_SECRET`, `VERIFACTU_*` (certificado AEAT),
`SES_HOSPEDAJES_*` (certificado Guardia Civil), `WHATSAPP_*`/`TWILIO_*`, `BOOKING_XML_ENDPOINT`,
`SALTO_*`/`ASSA_*` y `BMS_ENDPOINT`.
