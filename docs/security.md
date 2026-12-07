# Seguridad

Estado actual del plataforma y controles aplicados.

## Autenticación y autorización

- **JWT HS256** con expiración de 12 h, emitido por el gateway (`POST /v1/gateway/auth/login`).
- **Contraseñas con scrypt** (sal aleatoria de 16 bytes, 64 bytes de hash, comparación en tiempo constante).
- **Roles**: `recepcion`, `gerente`, `direccion`. Cada ruta del gateway declara un `minRole` (`any` o `manager`) y el hook `onRequest` rechaza con 403. El primer usuario se auto-registra (bootstrap); después solo `direccion` puede crear usuarios.
- **Auditoría RGPD**: las lecturas de datos personales (patrón `RGPD_AUDIT_PATTERN`) se registran en `rgpd_access_log` con usuario, IP y recurso.

## Pendiente (roadmap)

- **2FA/MFA (TOTP)** para roles `gerente`/`direccion` — recomendado antes de producción.
- **SSO/OIDC** para cadenas con proveedor corporativo.
- **IP allowlist** opcional por hotel y bloqueo por intentos fallidos (hoy el rate-limit del gateway limita por IP).
- Rotación de `JWT_SECRET` con claves duales.

## Datos

- Importes en céntimos enteros; fechas UTC `YYYY-MM-DD`.
- RGPD activo: consentimientos (`consents`), exportación de datos del huésped (`GET /v1/crm/profiles/:id/export`), anonimización (`POST /v1/crm/admin/anonymize`), borrado (`DELETE /v1/crm/profiles/:id`).
- Consentimiento explícito obligatorio (con base jurídica registrada) para traspasar datos de un huésped entre hoteles; toda transferencia queda auditada en `reservation_transfers`.
- Huella Verifactu encadenada en cada factura (integridad de la serie; envío real a AEAT pendiente, ver bloque 1).

## Transporte y despliegue

- TLS terminado en Caddy (H2 + redirección automática) con `docker-compose.prod.yml`.
- Los servicios internos solo escuchan en la red de Docker; el único punto de entrada es el gateway (3001–3018 no se exponen en prod, solo 3017 y 80/443).

## Secretos

- `JWT_SECRET`, `PMS_API_KEY`, contraseñas de base de datos se pasan por variables de entorno; nunca en el repositorio. En Kubernetes, usar Secrets con cifrado en reposo (etcd encryption / KMS).
