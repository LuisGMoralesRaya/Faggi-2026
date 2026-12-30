/* Faggi: mantiene cada charm unido a su pieza personalizada en el carrito.
   La pieza lleva _Grupo y _Charms ("variantId:cantidad,..."); cada charm lleva el mismo _Grupo. */
(function () {
  'use strict';

  var NOTICE_KEY = 'faggi-cart-notice';
  var running = null;
  var resuming = false;

  function api(url, body) {
    var options = { headers: { 'Accept': 'application/json' }, credentials: 'same-origin', cache: 'no-store' };
    if (body) {
      options.method = 'POST';
      options.headers['Content-Type'] = 'application/json';
      options.body = JSON.stringify(body);
    }
    return fetch(url, options);
  }

  async function getCart() {
    var response = await api('/cart.js');
    if (!response.ok) throw new Error('cart');
    return response.json();
  }

  function signature(cart) {
    return cart.items.map(function (item) { return item.key + ':' + item.quantity; }).sort().join('|');
  }

  function inspect(cart) {
    var groups = {};
    var fixes = [];

    cart.items.forEach(function (item) {
      var props = item.properties || {};
      var id = props._Grupo;
      if (!id) return;
      var group = groups[id] = groups[id] || { id: id, title: '', charmText: '', spec: '', pieces: 0, lines: {} };
      if (props['_Pieza personalizada']) {
        (group.lines[item.variant_id] = group.lines[item.variant_id] || []).push(item);
      } else if (props._Charms) {
        group.pieces += item.quantity;
        group.spec = props._Charms;
        group.title = item.product_title;
        group.charmText = props['Charms seleccionados'] || '';
      }
    });

    Object.keys(groups).forEach(function (id) {
      var group = groups[id];
      var wanted = {};
      group.spec.split(',').forEach(function (entry) {
        var parts = entry.split(':');
        if (Number(parts[0]) && Number(parts[1])) wanted[parts[0]] = Number(parts[1]) * group.pieces;
      });
      Object.keys(group.lines).forEach(function (variantId) {
        if (!wanted[variantId]) wanted[variantId] = 0;
      });
      Object.keys(wanted).forEach(function (variantId) {
        var lines = group.lines[variantId] || [];
        var current = lines.reduce(function (sum, line) { return sum + line.quantity; }, 0);
        if (current !== wanted[variantId]) {
          fixes.push({ group: group, variantId: Number(variantId), lines: lines, current: current, wanted: wanted[variantId] });
        }
      });
    });
    return fixes;
  }

  async function repair() {
    var cart = await getCart();
    var fixes = inspect(cart);
    if (!fixes.length) return { changed: false, problem: '' };

    for (var i = 0; i < fixes.length; i += 1) {
      var fix = fixes[i];
      if (fix.wanted > fix.current) {
        await api('/cart/add.js', { items: [{
          id: fix.variantId,
          quantity: fix.wanted - fix.current,
          properties: { '_Pieza personalizada': fix.group.title, '_Grupo': fix.group.id }
        }] });
      } else {
        var excess = fix.current - fix.wanted;
        for (var j = 0; j < fix.lines.length && excess > 0; j += 1) {
          var take = Math.min(excess, fix.lines[j].quantity);
          await api('/cart/change.js', { id: fix.lines[j].key, quantity: fix.lines[j].quantity - take });
          excess -= take;
        }
      }
    }

    var after = await getCart();
    var pending = inspect(after);
    return {
      changed: signature(cart) !== signature(after),
      problem: pending.length
        ? 'No hay existencias suficientes de los charms de "' + pending[0].group.title + '"' +
          (pending[0].group.charmText ? ' (' + pending[0].group.charmText + ')' : '') +
          '. Reduce la cantidad o elimina la pieza y personalízala de nuevo para continuar.'
        : ''
    };
  }

  function reconcile() {
    if (!running) {
      running = repair().then(function (result) { running = null; return result; }, function (error) { running = null; throw error; });
    }
    return running;
  }

  function onCartPage() {
    return /\/cart\/?$/.test(window.location.pathname);
  }

  function store(message) {
    try { sessionStorage.setItem(NOTICE_KEY, message); } catch (error) { /* sin almacenamiento */ }
  }

  function takeStored() {
    try {
      var message = sessionStorage.getItem(NOTICE_KEY) || '';
      sessionStorage.removeItem(NOTICE_KEY);
      return message;
    } catch (error) { return ''; }
  }

  function showNotice(message) {
    var host = document.querySelector('.cart-section .container');
    if (!message || !host) return;
    var box = host.querySelector('[data-faggi-cart-notice]');
    if (!box) {
      box = document.createElement('div');
      box.setAttribute('data-faggi-cart-notice', '');
      box.setAttribute('role', 'alert');
      box.style.cssText = 'margin-bottom:20px;padding:14px 18px;border:1px solid #f669a0;border-radius:8px;background:#fff5f9;color:#333;';
      host.insertBefore(box, host.firstChild);
    }
    box.textContent = message;
    box.scrollIntoView({ block: 'center' });
  }

  function goToCart(message) {
    store(message);
    if (onCartPage()) window.location.reload();
    else window.location.href = '/cart';
  }

  async function afterCartChange() {
    var result = await reconcile();
    if (!result.changed && !result.problem) return;
    var popup = document.querySelector('.cart__popup');
    if (onCartPage()) {
      if (result.changed) goToCart(result.problem);
      else showNotice(result.problem);
    } else if (result.problem || (popup && popup.offsetParent !== null)) {
      goToCart(result.problem);
    } else if (window.jQuery) {
      window.jQuery.get('/cart?view=json', function (html) {
        window.jQuery('#cart-info').html(html);
      }).always(function () {
        if (typeof nuranium !== 'undefined' && nuranium.updateMiniCart) nuranium.updateMiniCart();
      });
    }
  }

  function settled() {
    return new Promise(function (resolve) {
      var tries = 0;
      (function check() {
        if (!window.jQuery || !window.jQuery.active || tries >= 50) return resolve();
        tries += 1;
        setTimeout(check, 100);
      })();
    });
  }

  document.addEventListener('click', function (event) {
    if (resuming || !event.target.closest) return;
    var button = event.target.closest('[name="checkout"], a[href$="/checkout"]');
    if (!button) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    if (button.dataset.faggiChecking) return;
    button.dataset.faggiChecking = 'true';

    settled().then(reconcile).then(function (result) {
      if (result.problem || result.changed) {
        goToCart(result.problem || 'Actualizamos tu carrito para que incluya los charms de tu pieza. Revisa el total y continúa con tu compra.');
        return false;
      }
      return true;
    }, function () { return true; }).then(function (proceed) {
      delete button.dataset.faggiChecking;
      if (!proceed) return;
      if (!button.isConnected) {
        window.location.href = '/checkout';
        return;
      }
      resuming = true;
      button.click();
      resuming = false;
    });
  }, true);

  function start() {
    if (window.jQuery) {
      window.jQuery(document).on('ajaxComplete', function (event, xhr, settings) {
        if (settings && /\/cart\/change/.test(settings.url || '')) afterCartChange().catch(function () {});
      });
    }
    if (onCartPage()) {
      showNotice(takeStored());
      afterCartChange().catch(function () {});
    }
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start);
  else start();
})();
