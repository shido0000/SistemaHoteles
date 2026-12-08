(function () {
  'use strict';

  var API_BASE = (window.SistemaWidget && window.SistemaWidget.apiBase) || '/v1';
  var HOTEL_ID = window.SistemaWidget && window.SistemaWidget.hotelId;
  var container = null;

  var I18N = {
    es: {
      availability: 'Disponibilidad',
      notAvailable: 'No disponible',
      book: 'Reservar',
      loadError: 'No se pudo cargar la disponibilidad: ',
      firstName: 'Nombre',
      lastName: 'Apellidos',
      email: 'Email',
      confirm: 'Confirmar reserva',
      confirmed: '¡Reserva confirmada! Código: ',
      error: 'Error: ',
      containerMissing: 'SistemaWidget: contenedor '
    },
    en: {
      availability: 'Availability',
      notAvailable: 'Not available',
      book: 'Book',
      loadError: 'Could not load availability: ',
      firstName: 'First name',
      lastName: 'Last name',
      email: 'Email',
      confirm: 'Confirm booking',
      confirmed: 'Booking confirmed! Code: ',
      error: 'Error: ',
      containerMissing: 'SistemaWidget: container '
    }
  };

  function t(key) {
    var lng = (window.SistemaWidget && window.SistemaWidget.lang) || localStorage.getItem('sh_lang') || 'es';
    return (I18N[lng] && I18N[lng][key]) || I18N.es[key] || key;
  }

  function h(tag, attrs, children) {
    var el = document.createElement(tag);
    Object.keys(attrs || {}).forEach(function (k) {
      el.setAttribute(k, attrs[k]);
    });
    (children || []).forEach(function (c) {
      el.appendChild(typeof c === 'string' ? document.createTextNode(c) : c);
    });
    return el;
  }

  function euros(cents) {
    return cents === null || cents === undefined ? '—' : (cents / 100).toFixed(2) + ' €';
  }

  function fetchJson(path, options) {
    return fetch(API_BASE + path, Object.assign({ headers: { 'content-type': 'application/json' } }, options))
      .then(function (res) {
        if (!res.ok) throw new Error('HTTP ' + res.status);
        return res.json();
      });
  }

  function renderError(message) {
    container.innerHTML = '';
    container.appendChild(h('p', { class: 'shw-error' }, [t('loadError') + message]));
  }

  function renderQuotes(data) {
    container.innerHTML = '';
    container.appendChild(h('h3', {}, [t('availability')]));
    data.quotes.forEach(function (q) {
      var row = h('div', { class: 'shw-quote' }, [
        h('strong', {}, [q.roomTypeCode]),
        h('span', {}, [q.bookable ? euros(q.quote && q.quote.totalCents) : t('notAvailable')]),
        h(
          'button',
          {
            disabled: q.bookable ? undefined : 'disabled',
            onclick: function () {
              if (window.SistemaWidget.onBook) window.SistemaWidget.onBook(q);
              else openForm(q);
            }
          },
          [t('book')]
        )
      ]);
      container.appendChild(row);
    });
  }

  function openForm(quote) {
    container.innerHTML = '';
    var firstName = h('input', { placeholder: t('firstName') });
    var lastName = h('input', { placeholder: t('lastName') });
    var email = h('input', { type: 'email', placeholder: t('email') });
    var form = h(
      'form',
      {
        class: 'shw-form',
        onsubmit: function (e) {
          e.preventDefault();
          fetchJson(API_BASE + '/booking-engine/bookings', {
            method: 'POST',
            body: JSON.stringify({
              hotelId: HOTEL_ID,
              roomTypeId: quote.roomTypeId,
              ratePlanId: quote.ratePlanId || undefined,
              checkIn: params.checkIn,
              checkOut: params.checkOut,
              adults: Number(params.adults) || 2,
              children: Number(params.children) || 0,
              guest: { email: email.value, firstName: firstName.value, lastName: lastName.value }
            })
          })
            .then(function (res) {
              container.innerHTML = '';
              container.appendChild(h('p', { class: 'shw-ok' }, [t('confirmed') + res.code]));
            })
            .catch(function (err) {
              container.innerHTML = '';
              container.appendChild(h('p', { class: 'shw-error' }, [t('error') + err.message]));
            });
        }
      },
      [firstName, lastName, email, h('button', { type: 'submit' }, [t('confirm')])]
    );
    container.appendChild(form);
  }

  var params = {};
  var hotelSelect = null;

  function loadHotels() {
    return fetchJson(API_BASE + '/core-pms/hotels').then(function (res) {
      var hotels = Array.isArray(res) ? res : res.hotels || [];
      if (!HOTEL_ID && hotels.length > 0) {
        HOTEL_ID = hotels[0].id;
      }
      if (hotels.length > 1) {
        hotelSelect = h('select', {
          onchange: function (e) {
            HOTEL_ID = e.target.value;
            search();
          }
        });
        hotels.forEach(function (hotel) {
          var opt = h('option', { value: hotel.id }, [hotel.name || hotel.id]);
          if (hotel.id === HOTEL_ID) opt.setAttribute('selected', '');
          hotelSelect.appendChild(opt);
        });
        container.insertBefore(hotelSelect, container.firstChild);
      }
      return hotels;
    });
  }

  function search() {
    var today = new Date();
    var checkIn = new Date(today);
    checkIn.setUTCDate(checkIn.getUTCDate() + 1);
    var checkOut = new Date(today);
    checkOut.setUTCDate(checkOut.getUTCDate() + 3);
    params = {
      checkIn: checkIn.toISOString().slice(0, 10),
      checkOut: checkOut.toISOString().slice(0, 10),
      adults: '2',
      children: '0'
    };
    fetchJson(
      API_BASE + '/booking-engine/quote?hotelId=' + HOTEL_ID + '&from=' + params.checkIn + '&to=' + params.checkOut
    )
      .then(renderQuotes)
      .catch(function (err) {
        renderError(err.message);
      });
  }

  window.SistemaWidget = window.SistemaWidget || {};
  window.SistemaWidget.mount = function (selector) {
    container = document.querySelector(selector);
    if (!container) throw new Error(t('containerMissing') + selector);
    container.className = (container.className || '') + ' shw-root';
    if (HOTEL_ID) {
      search();
    } else {
      loadHotels().then(search).catch(function (err) {
        renderError(err.message);
      });
    }
  };
})();
