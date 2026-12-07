# Soporte y SLA

## Canales

| Canal | Uso | Horario |
|---|---|---|
| Incidencias GitHub (repo privado de soporte) | Bugs y consultas técnicas | 24×7 con seguimiento |
| Email de soporte | Todo lo anterior, para equipos no técnicos | L–V 9:00–19:00 CET |
| Teléfono de guardia | Incidencias P1 (hotel sin poder operar) | 24×7 |

## Severidades y tiempos objetivo

| Severidad | Definición | Primera respuesta | Resolución objetivo |
|---|---|---|---|
| **P1** | Recepción no puede facturar ni hacer check-in; plataforma caída | 30 min | 4 h (workaround) / 24 h (fix) |
| **P2** | Módulo degradado (p. ej. channel manager sin sincronizar) | 2 h | 24 h |
| **P3** | Error puntual sin bloquear la operación | 8 h | 5 días laborables |
| **P4** | Duda, mejora, consulta | 24 h | Roadmap |

## Estado del servicio

- Métricas Prometheus + dashboards Grafana incluidos (`deploy/grafana`).
- `GET /healthz` por servicio; el gateway expone `GET /v1` con el mapa de servicios.
- El relay opcional de RabbitMQ desacopla los eventos si un consumidor se cae (perfil `bus` de docker-compose).

## Mantenimientos

- Ventana estándar: martes 04:00–06:00 CET, avisando 48 h antes.
- Las migraciones son idempotentes, con `pg_advisory_lock`, seguras ante arranques concurrentes y sin corte de servicio salvo aviso.

## Escalado

P1 sin respuesta en 30 min → escala automática al responsable de guardia. Cada incidencia cierra con post-mortem si fue P1/P2.
