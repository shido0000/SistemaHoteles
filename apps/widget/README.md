# Widget de reserva embebible

Incluye `widget.js` en tu web y móntalo en un contenedor:

```html
<div id="sistema-widget"></div>
<script src="https://tu-dominio/widget.js"></script>
<script>
  window.SistemaWidget = { apiBase: 'https://api.tu-hotel.com/v1', hotelId: 'uuid-opcional' };
  window.SistemaWidget.mount('#sistema-widget');
</script>
```

- Multi-propiedad: si no se fija `hotelId` y el PMS tiene más de un hotel, muestra un selector.
- Consumo: `GET /v1/booking-engine/quote` y `POST /v1/booking-engine/bookings`.
