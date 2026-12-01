(function (app) {
  "use strict";

  app.addToCart = function (id) {
    var product = app.state.products.find(function (item) { return item.id === id; });
    if (product && app.inventoryType(product) === "ingredient") {
      app.notify("Los insumos no se pueden cobrar desde el punto de venta.");
      return;
    }
    if (!product || product.stock <= 0) { app.notify("Este producto no tiene existencias."); return; }
    var item = app.cart.find(function (row) { return row.id === id; });
    if (item && item.quantity >= product.stock) { app.notify("No hay más unidades disponibles."); return; }
    if (item) item.quantity++;
    else app.cart.push({ id: id, quantity: 1 });
    app.render();
  };

  app.changeQuantity = function (id, delta) {
    var product = app.state.products.find(function (item) { return item.id === id; });
    var item = app.cart.find(function (row) { return row.id === id; });
    if (!item || !product) return;
    if (delta > 0 && item.quantity >= product.stock) { app.notify("No hay más unidades disponibles."); return; }
    item.quantity += delta;
    if (item.quantity <= 0) {
      app.cart = app.cart.filter(function (row) { return row.id !== id; });
      if (!app.cart.length) app.cashReceived = "";
    }
    app.render();
  };

  app.openReturnModal = function (saleId) {
    var sale = app.state.sales.find(function (item) { return item.id === saleId; });
    if (!sale || sale.voided) {
      app.notify("No se encontró una venta disponible para devolver.");
      return;
    }

    var returnableItems = sale.items.filter(function (item) {
      return item.id && item.quantity > (item.returnedQuantity || 0);
    });
    if (!returnableItems.length) {
      app.notify("No hay artículos disponibles para devolver. Verifica que la migración de devoluciones esté instalada.");
      return;
    }

    var itemRows = returnableItems.map(function (item) {
      var remaining = item.quantity - (item.returnedQuantity || 0);
      return '<label class="return-item"><span><strong>' + app.esc(item.name) +
        '</strong><small>' + remaining + ' disponible(s) · ' + app.moneyPair(item.price) + ' c/u</small></span>' +
        '<input type="number" name="' + app.esc(item.id) + '" min="0" max="' + remaining +
        '" step="1" value="0" inputmode="numeric" aria-label="Cantidad a devolver de ' + app.esc(item.name) + '"></label>';
    }).join("");

    document.getElementById("modal-root").innerHTML =
      '<div class="modal-backdrop"><form class="modal" id="return-sale-form" data-sale-id="' + app.esc(sale.id) +
      '"><div class="modal-head"><h2>Devolver artículos · Ticket #' + app.esc(sale.receipt) +
      '</h2><button class="close-button" type="button" data-action="close-modal" aria-label="Cerrar">×</button></div>' +
      '<p class="panel-subtitle">Indica cuántas unidades devuelve el cliente. La devolución repone el inventario y ajusta los reportes; el reembolso de dinero se hace por separado.</p>' +
      '<div class="return-items">' + itemRows + '</div><p class="login-error" id="return-error" role="alert" aria-live="polite"></p>' +
      '<div class="modal-actions"><button class="button" type="button" data-action="close-modal">Cancelar</button>' +
      '<button class="button primary" type="submit">Registrar devolución</button></div></form></div>';
  };

  app.processSaleReturn = async function (event) {
    event.preventDefault();
    var form = event.target;
    var items = [];
    var invalid = false;
    Array.prototype.forEach.call(form.querySelectorAll('input[type="number"]'), function (input) {
      var quantity = Number(input.value);
      var maximum = Number(input.max);
      if (!Number.isInteger(quantity) || quantity < 0 || quantity > maximum) {
        input.setCustomValidity("Ingresa una cantidad entera entre 0 y " + maximum + ".");
        input.reportValidity();
        invalid = true;
        return;
      }
      input.setCustomValidity("");
      if (quantity > 0) items.push({ sale_item_id: input.name, quantity: quantity });
    });
    if (invalid) return;
    if (!items.length) {
      document.getElementById("return-error").textContent = "Selecciona al menos una unidad para devolver.";
      return;
    }

    var submitButton = form.querySelector('button[type="submit"]');
    submitButton.disabled = true;
    try {
      var result = await window.MercadoAuth.getSupabaseClient().rpc("return_sale", {
        p_sale_id: form.dataset.saleId,
        p_items: items
      });
      if (result.error) throw result.error;
      var returned = Array.isArray(result.data) ? result.data[0] : result.data;
      if (!returned || !returned.return_id) throw new Error("Supabase no confirmó la devolución.");
      document.getElementById("modal-root").innerHTML = "";
      try {
        await app.reloadCloudData();
        app.render();
        app.notify("Devolución registrada por " + app.moneyPair(Number(returned.amount)) + ". Reembolsa el dinero por separado.");
      } catch (error) {
        console.error("La devolución se registró, pero no se pudo actualizar el estado:", error);
        app.notify("Devolución registrada; recarga la página para actualizar inventario y reportes.");
      }
    } catch (error) {
      console.error("No se pudo registrar la devolución:", error);
      var errorElement = document.getElementById("return-error");
      if (errorElement) errorElement.textContent = "No se pudo registrar la devolución: " + (error.message || "Error de Supabase.");
      submitButton.disabled = false;
    }
  };

  app.voidSale = async function (saleId) {
    var sale = app.state.sales.find(function (item) { return item.id === saleId; });
    if (!sale || sale.voided) {
      app.notify("No se encontró una venta disponible para anular.");
      return;
    }
    if (!window.confirm("¿Anular por completo el ticket #" + sale.receipt + "? Se repondrán al inventario las unidades que aún no se hayan devuelto y la venta dejará de contar en los reportes. El dinero no se reembolsa automáticamente.")) return;

    try {
      var result = await window.MercadoAuth.getSupabaseClient().rpc("void_sale", {
        p_sale_id: sale.id
      });
      if (result.error) throw result.error;
      var voided = Array.isArray(result.data) ? result.data[0] : result.data;
      if (!voided || !voided.return_id) throw new Error("Supabase no confirmó la anulación.");
      try {
        await app.reloadCloudData();
        app.render();
        app.notify("Venta anulada. Se repuso el inventario; procesa el reembolso por separado.");
      } catch (error) {
        console.error("La venta se anuló, pero no se pudo actualizar el estado:", error);
        app.notify("Venta anulada; recarga la página para actualizar inventario y reportes.");
      }
    } catch (error) {
      console.error("No se pudo anular la venta:", error);
      app.notify("No se pudo anular la venta: " + (error.message || "Error de Supabase."));
    }
  };

  app.updateChange = function () {
    var form = document.getElementById("checkout-form");
    if (!form) return;
    var method = document.getElementById("payment-method").value;
    document.getElementById("cash-field").style.display = method === "Efectivo" ? "grid" : "none";
    var total = app.cart.reduce(function (sum, item) {
      var product = app.state.products.find(function (p) { return p.id === item.id; });
      return sum + (product ? product.price * item.quantity : 0);
    }, 0);
    var received = Number(document.getElementById("cash-received").value);
    var due = document.getElementById("change-due");
    if (method === "Efectivo" && received >= total && total > 0) {
      due.innerHTML = "Cambio: " + app.moneyPair(received - total);
    } else if (method === "Efectivo" && received > 0 && received < total) {
      due.innerHTML = "Faltan: " + app.moneyPair(total - received);
    } else {
      due.textContent = "";
    }
  };

  app.checkout = async function (event) {
    event.preventDefault();
    if (!app.cart.length || app.isSavingSale) return;
    var method = document.getElementById("payment-method").value;
    var total = 0;
    var items = [];

    for (var i = 0; i < app.cart.length; i++) {
      var product = app.state.products.find(function (p) { return p.id === app.cart[i].id; });
      if (!product || app.inventoryType(product) === "ingredient" || product.stock < app.cart[i].quantity) {
        app.notify("El inventario cambió. Revisa la venta antes de cobrar.");
        app.render();
        return;
      }
      total += product.price * app.cart[i].quantity;
      items.push({
        productId: product.id,
        product_id: product.id,
        name: product.name,
        quantity: app.cart[i].quantity,
        price: product.price,
        cost: product.cost
      });
    }

    var cash = method === "Efectivo" ? Number(document.getElementById("cash-received").value) : total;
    if (!Number.isFinite(cash) || cash < total) { app.notify("El efectivo recibido no cubre el total."); return; }

    app.isSavingSale = true;
    var submitButton = document.querySelector('#checkout-form [type="submit"]');
    if (submitButton) submitButton.disabled = true;

    try {
      var result = await window.MercadoAuth.getSupabaseClient().rpc("register_sale", {
        p_payment_method: method,
        p_cash_received: cash,
        p_items: items.map(function (item) {
          return { product_id: item.product_id, quantity: item.quantity };
        })
      });
      if (result.error) throw result.error;
      var saved = Array.isArray(result.data) ? result.data[0] : result.data;
      if (!saved || !saved.sale_id) throw new Error("Supabase no confirmó el registro de la venta.");

      var sale = {
        id: saved.sale_id,
        receipt: saved.receipt,
        createdAt: new Date().toISOString(),
        total: Number(saved.total),
        profit: Number(saved.profit),
        method: method,
        cash: cash,
        change: Math.max(cash - Number(saved.total), 0),
        items: items
      };

      app.cart.length = 0;
      app.cashReceived = "";
      app.paymentMethod = "Efectivo";
      var refreshError = null;
      try {
        await app.reloadCloudData();
        sale = app.state.sales.find(function (row) { return row.id === saved.sale_id; }) || sale;
      } catch (error) {
        refreshError = error;
        console.error("La venta se guardó, pero no se pudo actualizar el estado desde Supabase:", error);
        items.forEach(function (item) {
          var product = app.state.products.find(function (row) { return row.id === item.productId; });
          if (!product) return;
          product.stock -= item.quantity;
          app.state.movements.unshift({
            id: "pending-refresh-" + Date.now() + Math.random().toString(16).slice(2),
            productId: product.id,
            productName: product.name,
            type: "Salida por venta",
            quantity: -item.quantity,
            date: sale.createdAt
          });
        });
        app.state.sales.push(sale);
        app.saveState();
      }

      app.render();
      app.showReceipt(sale);
      if (refreshError) app.notify("Venta guardada en Supabase; recarga para actualizar el inventario.");
    } catch (error) {
      console.error("No se pudo registrar la venta en Supabase:", error);
      try {
        await app.reloadCloudData();
        app.render();
      } catch (refreshError) {
        console.error("Tampoco se pudo actualizar el estado desde Supabase:", refreshError);
      }
      app.notify("No se pudo guardar la venta: " + (error.message || "Error de Supabase."));
    } finally {
      app.isSavingSale = false;
      if (submitButton && document.body.contains(submitButton)) submitButton.disabled = false;
    }
  };

  app.showReceipt = function (sale) {
    var itemRows = sale.items.map(function (item) {
      return '<div class="receipt-line"><span>' + app.esc(item.quantity + " × " + item.name) +
        '</span><span>' + app.moneyPair(item.quantity * item.price) + '</span></div>';
    }).join("");

    document.getElementById("modal-root").innerHTML =
      '<div class="modal-backdrop" id="receipt-backdrop"><div class="modal"><div class="modal-head"><h2>Venta completada</h2>' +
      '<button class="close-button" data-action="close-modal" aria-label="Cerrar">×</button></div><div class="receipt"><h3>PENSANDO EN REDES C.A.</h3>' +
      '<div class="receipt-center">RIF: J-12345678-9</div>' +
      '<div class="receipt-center">Gracias por tu compra</div><hr><div>Ticket: #' + app.esc(sale.receipt) +
      '</div><div>' + app.esc(new Intl.DateTimeFormat("es-VE", { dateStyle: "short", timeStyle: "short" }).format(new Date(sale.createdAt))) +
      '</div><hr>' + itemRows + '<hr><div class="receipt-line"><strong>TOTAL</strong><strong>' +
      app.moneyPair(sale.total) + '</strong></div><div>Método de pago: ' + app.esc(sale.method) +
      '</div>' + (sale.method === "Efectivo" ? '<div class="receipt-payment">Efectivo: ' + app.moneyPair(sale.cash) +
      '</div><div class="receipt-payment">Cambio: ' + app.moneyPair(sale.change) + '</div>' : '') +
      '<hr><div class="receipt-center">¡Vuelve pronto!</div></div><div class="modal-actions">' +
      '<button class="button" data-action="close-modal">Cerrar</button>' +
      '<button class="button primary" data-action="print-receipt">Imprimir ticket</button></div></div></div>';
  };
})(window.MercadoApp = window.MercadoApp || {});
