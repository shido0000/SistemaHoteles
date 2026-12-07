# Check-in digital (app de huésped)

Página estática lista para servir desde cualquier CDN/Nginx.

1. Recepción crea el check-in: `POST /v1/checkin/checkins {"reservationCode": "..."}` → devuelve `token`.
2. Se envía al huésped el enlace `https://tu-dominio/checkin/?token=<token>`.
3. El huésped sube una foto del documento (OCR client-side vía `/v1/checkin/ocr/document`, con tesseract.js en el servidor o fallback manual), completa el registro de viajeros y recibe su llave móvil (PIN).

Config: `localStorage.sh_api` o el valor por defecto `http://localhost:3017/v1` (gateway).
