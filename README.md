# SistemaHoteles

Suite hotelera modular para el mercado español (Barcelona/Cataluña): microservicios
Node/TypeScript que se interconectan por API para cubrir distribución, reservas y
operación básica de un hotel.

## Arquitectura

```
huésped ──► booking-engine (:3002) ──┐
OTA ──► channel-manager (:3003) ─────┼──► core-pms (:3001) ──► PostgreSQL
                                     │         │
                                     │         └── outbox de eventos (tabla `events`)
                                     └── API REST (Fastify), lógica compartida en @sistema/shared
```

- **`services/core-pms`** — núcleo: hoteles, tipos de habitación, habitaciones,
  tarifas, huéspedes, reservas, check-in/out, cargos a folio, disponibilidad
  y un outbox de eventos de dominio (`reservation.created`, `reservation.checked_in`, ...).
- **`services/booking-engine`** — motor de reserva directa: consulta disponibilidad
  y tarifas del PMS, calcula el precio por noche y crea la reserva con canal `direct`.
- **`services/channel-manager`** — receptor de webhooks de OTAs (Booking.com, Expedia,
  Airbnb): mapea anuncios a tipos de habitación, deduplica por referencia externa
  y crea la reserva en el PMS con el canal correspondiente.
- **`packages/shared`** — contratos de dominio, eventos, reglas de precios y
  disponibilidad compartidas (funciones puras con tests).

## Requisitos

- Node.js >= 20
- PostgreSQL (local o vía docker-compose)

## Puesta en marcha con Docker

```bash
docker compose up --build
# core-pms         http://localhost:3001
# booking-engine   http://localhost:3002
# channel-manager  http://localhost:3003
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
| `DATABASE_URL` | core-pms | Cadena de conexión PostgreSQL (obligatoria) |
| `PMS_BASE_URL` | booking-engine, channel-manager | URL del PMS (por defecto `http://localhost:3001`) |
| `PMS_API_KEY` | todos | Si se define en core-pms, obligatoria como cabecera `x-api-key` en el resto |
| `PORT` | todos | Puerto de escucha (3001/3002/3003 por defecto) |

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

## Roadmap de módulos

Fases siguientes de la suite (ver `docs/architecture.md`):

1. Fase 1 (este repo): núcleo PMS + booking engine + channel manager
2. Fase 2: RMS, rate shopping, CRS, pagos (PSP, tokenización)
3. Fase 3: housekeeping, mantenimiento, POS F&B, inventario, spa, eventos/MICE
4. Fase 4: CRM, mensajería (WhatsApp), check-in digital con OCR, upselling, reputación, loyalty
5. Fase 5: ERP/USALI, factura electrónica (Verifactu/Facturae), IEET, SES.Hospedajes, RRHH, BI
6. Fase 6: IoT/BMS, cerraduras, Wi-Fi
