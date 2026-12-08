# Backups y recuperación (DR)

## Objetivos

| Métrica | Objetivo |
|---|---|
| RPO (pérdida máxima de datos) | ≤ 15 min (WAL continuo) |
| RTO (tiempo de recuperación) | ≤ 1 h |
| Retención | 7 diarias · 4 semanales · 12 mensuales |

## Qué respaldar

1. **Postgres** — es el estado único de la plataforma (todos los servicios comparten esquemas en una base). 
2. **Configuración de observabilidad** — provisionado de Grafana/Prometheus en `deploy/` (versionado en git).
3. `JWT_SECRET` y claves — gestionadas por el operador, no respaldar en claro.

## Procedimiento

- Backup lógico diario: `pg_dump -Fc sistema_hoteles > backup-$(date +%F).dump` (script `scripts/backup.sh`, cron recomendado 03:00).
- WAL continuo con `pgBackRest` o `wal-g` para RPO de minutos y PITR ("recuperar a las 12:47 del martes").
- Probar la restauración **cada mes** en un entorno desechable: `pg_restore -d sistema_hoteles_restore backup.dump` + `docker compose up` + smoke-platform en verde.

## Verificación de integridad

El smoke `scripts/smoke-platform.js` actúa como chequeo post-restauración: si los 39 checks pasan, la restauración es válida.

## Desastre

1. Aprovisionar Postgres limpio (Docker/K8s).
2. Restaurar el último backup + replay de WAL hasta el momento deseado.
3. Arrancar la plataforma (`docker compose up -d`) — las migraciones son idempotentes y usan advisory lock, seguras ante arranques concurrentes.
4. Ejecutar smokes y abrir al usuario.

## Pendiente

- Réplicas de lectura y failover automático (Patroni o gestionado por el proveedor de Postgres).
- Copias cifradas en reposo y en otra región (bloque 1 de producción).
