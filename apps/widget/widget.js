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
      containerMissing: 'SistemaWidget: contenedor ',
      promoPlaceholder: 'C\u00f3digo promocional',
      apply: 'Aplicar',
      waitlistTitle: 'Sin disponibilidad',
      waitlistCta: 'Ap\u00fantate a la lista de espera',
      waitlistOk: '\u00a1Apuntado! Te avisaremos si se libera.',
      waitlistFail: 'No se pudo registrar en la lista de espera'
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
      if (c === null || c === undefined) return;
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

  var currentData = null;

  function renderQuotes(data) {
    currentData = data;
    container.innerHTML = '';
    container.appendChild(h('h3', {}, [t('availability')]));
    var promoInput = h('input', { class: 'shw-promo', placeholder: t('promoPlaceholder') });
    var promoBtn = h('button', { type: 'button' }, [t('apply')]);
    promoBtn.addEventListener('click', function () {
      search(promoInput.value.trim() || undefined);
    });
    var promoRow = h('div', { class: 'shw-promo-row' }, [promoInput, promoBtn]);
    container.appendChild(promoRow);
    data.quotes.forEach(function (q) {
      var row = h('div', { class: 'shw-quote' }, [
        h('strong', {}, [q.roomTypeCode]),
        h('span', {}, [q.bookable ? euros(q.quote && q.quote.totalCents) : t('notAvailable')]),
        !q.bookable
          ? h('button', { type: 'button', onclick: function () { joinWaitlist(q); } }, [t('waitlistCta')])
          : null,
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
              promoCode: currentPromo || undefined,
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
  var currentPromo = null;

  function joinWaitlist(quote) {
    var firstName = h('input', { placeholder: t('firstName') });
    var lastName = h('input', { placeholder: t('lastName') });
    var email = h('input', { type: 'email', placeholder: t('email') });
    var form = h(
      'form',
      {
        class: 'shw-form',
        onsubmit: function (e) {
          e.preventDefault();
          fetchJson(API_BASE + '/hotels/' + HOTEL_ID + '/waitlist', {
            method: 'POST',
            body: JSON.stringify({
              guestEmail: email.value,
              guestName: (firstName.value + ' ' + lastName.value).trim(),
              checkIn: params.checkIn,
              checkOut: params.checkOut,
              roomTypeId: quote.roomTypeId
            })
          })
            .then(function () {
              container.innerHTML = '';
              container.appendChild(h('p', { class: 'shw-ok' }, [t('waitlistOk')]));
            })
            .catch(function () {
              container.innerHTML = '';
              container.appendChild(h('p', { class: 'shw-error' }, [t('waitlistFail')]));
            });
        }
      },
      [firstName, lastName, email, h('button', { type: 'submit' }, [t('confirm')])]
    );
    container.innerHTML = '';
    container.appendChild(h('h3', {}, [t('waitlistTitle')]));
    container.appendChild(form);
  }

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

  function search(promoCode) {
    currentPromo = promoCode || null;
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
      API_BASE + '/booking-engine/quote?hotelId=' + HOTEL_ID + '&from=' + params.checkIn + '&to=' + params.checkOut +
        (currentPromo ? '&promoCode=' + encodeURIComponent(currentPromo) : '')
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
