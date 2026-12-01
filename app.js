(function (app) {
  "use strict";

  if (!window.MercadoAuth || !window.MercadoAuth.isAuthenticated()) {
    window.location.replace("login.html");
    return;
  }

  var pageNames = {
    dashboard: "Resumen",
    pos: "Punto de venta",
    inventory: "Inventario",
    reports: "Reportes"
  };

  app.page = document.body.dataset.page;
  if (!pageNames[app.page]) throw new Error("La página actual no tiene una vista válida.");
  document.querySelectorAll(".nav a[data-page]").forEach(function (link) {
    var isCurrentPage = link.dataset.page === app.page;
    link.classList.toggle("active", isCurrentPage);
    if (isCurrentPage) link.setAttribute("aria-current", "page");
    else link.removeAttribute("aria-current");
  });

  var mobileMenu = document.getElementById("mobile-menu");
  var sidebar = document.getElementById("sidebar");
  var sidebarBackdrop = document.getElementById("sidebar-backdrop");

  function setPageContentInert(isInert) {
    document.getElementById("content").inert = isInert;
    document.getElementById("breadcrumb-nav").inert = isInert;
    document.querySelector(".top-actions").inert = isInert;
  }

  function closeMobileSidebar() {
    var wasOpen = sidebar.classList.contains("open");
    sidebar.classList.remove("open");
    sidebar.inert = window.matchMedia("(max-width: 720px)").matches;
    setPageContentInert(false);
    mobileMenu.setAttribute("aria-expanded", "false");
    mobileMenu.setAttribute("aria-label", "Abrir menú");
    sidebarBackdrop.hidden = true;
    if (wasOpen && window.matchMedia("(max-width: 720px)").matches) mobileMenu.focus();
  }

  function toggleMobileSidebar() {
    var isOpen = sidebar.classList.toggle("open");
    sidebar.inert = !isOpen;
    setPageContentInert(isOpen);
    mobileMenu.setAttribute("aria-expanded", isOpen ? "true" : "false");
    mobileMenu.setAttribute("aria-label", isOpen ? "Cerrar menú" : "Abrir menú");
    sidebarBackdrop.hidden = !isOpen;
    if (isOpen) sidebar.querySelector(".nav a").focus();
  }

  function syncSidebarForViewport() {
    var isMobile = window.matchMedia("(max-width: 720px)").matches;
    if (!isMobile) {
      sidebar.classList.remove("open");
      sidebar.inert = false;
      setPageContentInert(false);
      mobileMenu.setAttribute("aria-expanded", "false");
      mobileMenu.setAttribute("aria-label", "Abrir menú");
      sidebarBackdrop.hidden = true;
    } else {
      sidebar.inert = !sidebar.classList.contains("open");
      setPageContentInert(sidebar.classList.contains("open"));
    }
  }
  syncSidebarForViewport();
  window.addEventListener("resize", syncSidebarForViewport);

  app.render = function () {
    var breadcrumb = '<a href="index.html" class="breadcrumb-link" data-page="dashboard">Tienda</a>';
    if (app.page === "inventory") {
      breadcrumb += '<span class="breadcrumb-separator" aria-hidden="true">›</span>' +
        '<a href="inventario.html" class="breadcrumb-link" data-page="inventory">Inventario</a>' +
        '<span class="breadcrumb-separator" aria-hidden="true">›</span>' +
        '<span class="breadcrumb-current" aria-current="page">Productos para vender</span>';
    } else {
      breadcrumb += '<span class="breadcrumb-separator" aria-hidden="true">›</span>' +
        '<span class="breadcrumb-current" aria-current="page">' + pageNames[app.page] + '</span>';
    }
    document.getElementById("breadcrumb-nav").innerHTML = breadcrumb;
    document.getElementById("nav-alert-count").textContent = app.stockAlerts().length;
    document.getElementById("today").textContent =
      new Intl.DateTimeFormat("es-VE", { weekday: "short", day: "numeric", month: "short" }).format(new Date());

    var content = document.getElementById("content");
    if (!app.dataReady) {
      content.innerHTML = app.dataError
        ? '<section class="panel"><div class="panel-title">No se pudo conectar con Supabase</div><p class="panel-subtitle">' +
          app.esc(app.dataError) + '</p><button class="button primary" data-action="retry-data">Reintentar</button></section>'
        : '<section class="panel" role="status"><div class="panel-title">Conectando con Supabase…</div><p class="panel-subtitle">Cargando inventario y ventas.</p></section>';
      return;
    }
    if (app.page === "dashboard") content.innerHTML = app.renderDashboard();
    else if (app.page === "inventory") content.innerHTML = app.renderInventory();
    else if (app.page === "pos") content.innerHTML = app.renderPos();
    else content.innerHTML = app.renderReports();

    if (app.page === "pos") app.updateChange();
  };

  app.startDataLoad = function () {
    app.dataReady = false;
    app.dataError = "";
    app.render();
    return app.initializeData().then(function () {
      app.dataReady = true;
      app.render();
    }).catch(function (error) {
      console.error("No se pudieron cargar los datos de Supabase:", error);
      app.dataError = error.message || "Verifica la conexión y la configuración de Supabase.";
      app.render();
    });
  };

  document.addEventListener("click", function (event) {
    if (event.target.classList.contains("modal-backdrop") && !event.target.querySelector("form")) {
      document.getElementById("modal-root").innerHTML = "";
      return;
    }

    var pageLink = event.target.closest("a[data-page]");
    var opensSeparatePage = pageLink && (
      event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey ||
      (pageLink.target && pageLink.target !== "_self")
    );
    if (pageLink && !opensSeparatePage && !app.savePageState()) {
      event.preventDefault();
      app.notify("No se pudo conservar el estado. Revisa el almacenamiento del navegador e inténtalo de nuevo.");
      return;
    }

    var periodButton = event.target.closest("[data-period]");
    if (periodButton) {
      app.reportPeriod = periodButton.dataset.period;
      app.render();
      return;
    }

    var actionButton = event.target.closest("[data-action]");
    if (!actionButton) return;
    var action = actionButton.dataset.action;

    if (action === "retry-data") app.startDataLoad();
    else if (action === "add-product") app.openProductModal();
    else if (action === "delete-product") app.deleteProduct(actionButton.dataset.id);
    else if (action === "stock") app.openStockModal(actionButton.dataset.id);
    else if (action === "inventory-selection") app.openInventorySelection();
    else if (action === "container-search") app.openContainerSearch();
    else if (action === "toggle-inventory-selection") {
      app.inventorySelectionIds = app.inventorySelectionIds || [];
      var selectedIndex = app.inventorySelectionIds.indexOf(actionButton.dataset.id);
      if (selectedIndex === -1) app.inventorySelectionIds.push(actionButton.dataset.id);
      else app.inventorySelectionIds.splice(selectedIndex, 1);
      app.openInventorySelection();
      Array.prototype.some.call(document.querySelectorAll('[data-action="toggle-inventory-selection"]'), function (checkbox) {
        if (checkbox.dataset.id !== actionButton.dataset.id) return false;
        checkbox.focus();
        return true;
      });
    } else if (action === "clear-inventory-selection") {
      app.inventorySelectionIds = [];
      app.openInventorySelection();
    } else if (action === "export-selection") app.exportInventorySelection();
    else if (action === "add-cart") {
      var previousQuantity = app.cart.reduce(function (total, item) { return total + item.quantity; }, 0);
      app.addToCart(actionButton.dataset.id);
      var currentQuantity = app.cart.reduce(function (total, item) { return total + item.quantity; }, 0);
      if (currentQuantity > previousQuantity) {
        app.notify("Producto agregado a la venta.");
        if (window.matchMedia("(max-width: 720px)").matches) {
          var cartRows = document.querySelectorAll(".cart-row");
          Array.prototype.forEach.call(cartRows, function (row) {
            if (row.dataset.productId === actionButton.dataset.id) row.classList.add("just-added");
          });
          var checkoutButton = document.querySelector('#checkout-form button[type="submit"]');
          if (checkoutButton) {
            checkoutButton.classList.add("checkout-attention");
            checkoutButton.scrollIntoView({
              behavior: window.matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth",
              block: "center"
            });
            checkoutButton.focus({ preventScroll: true });
          }
        }
      }
    } else if (action === "qty") app.changeQuantity(actionButton.dataset.id, Number(actionButton.dataset.delta));
    else if (action === "clear-cart") {
      app.cart.length = 0;
      app.cashReceived = "";
      app.render();
    } else if (action === "close-modal") document.getElementById("modal-root").innerHTML = "";
    else if (action === "return-sale") app.openReturnModal(actionButton.dataset.id);
    else if (action === "void-sale") app.voidSale(actionButton.dataset.id);
    else if (action === "print-receipt") window.print();
    else if (action === "export-excel") app.exportExcel();
  });

  document.addEventListener("click", function (event) {
    var inventoryFilter = event.target.closest("[data-inventory-status]");
    if (!inventoryFilter) return;
    app.inventoryStatusFilter = inventoryFilter.dataset.inventoryStatus;
    app.render();
  });

  document.addEventListener("input", function (event) {
    var inputId = event.target.id;
    if (event.target.matches("[data-currency-kind]")) {
      app.syncCurrencyInput(event.target);
      if (event.target.closest("#cash-field")) {
        app.cashReceived = document.getElementById("cash-received").value;
        app.updateChange();
      }
    } else if (inputId === "container-search") {
      var containerCursor = event.target.selectionStart;
      app.containerSearchTerm = event.target.value;
      app.renderContainerSearch();
      var containerReplacement = document.getElementById("container-search");
      if (containerReplacement) {
        containerReplacement.setSelectionRange(containerCursor, containerCursor);
      }
    } else if (inputId === "inventory-search" || inputId === "pos-search") {
      var cursor = event.target.selectionStart;
      app.searchTerm = event.target.value;
      app.render();
      var replacement = document.getElementById(inputId);
      if (replacement) {
        replacement.focus();
        replacement.setSelectionRange(cursor, cursor);
      }
    } else if (inputId === "cash-received") app.updateChange();
  });

  document.addEventListener("change", function (event) {
    if (event.target.id === "payment-method") {
      app.paymentMethod = event.target.value;
      app.updateChange();
    }
    if (event.target.id === "report-date") {
      if (!event.target.value) {
        event.target.value = app.reportDate;
        return;
      }
      app.reportDate = event.target.value;
      app.render();
    }
    if (event.target.id === "inventory-category") {
      app.inventoryCategoryFilter = event.target.value;
      app.render();
    }
  });

  document.addEventListener("submit", function (event) {
    if (event.target.id === "checkout-form") app.checkout(event);
    else if (event.target.id === "return-sale-form") app.processSaleReturn(event);
    else if (event.target.id === "product-form") app.saveProduct(event);
    else if (event.target.id === "stock-form") app.saveStock(event);
  });

  mobileMenu.addEventListener("click", toggleMobileSidebar);
  sidebarBackdrop.addEventListener("click", closeMobileSidebar);

  var sidebarToggle = document.getElementById("sidebar-toggle");
  var savedSidebarState = localStorage.getItem("mercado-sidebar-collapsed") === "true";
  document.querySelector(".app").classList.toggle("sidebar-collapsed", savedSidebarState);
  sidebarToggle.setAttribute("aria-label", savedSidebarState ? "Desplegar barra lateral" : "Plegar barra lateral");
  sidebarToggle.setAttribute("title", savedSidebarState ? "Desplegar barra lateral" : "Plegar barra lateral");
  sidebarToggle.addEventListener("click", function () {
    var collapsed = document.querySelector(".app").classList.toggle("sidebar-collapsed");
    localStorage.setItem("mercado-sidebar-collapsed", collapsed ? "true" : "false");
    sidebarToggle.setAttribute("aria-label", collapsed ? "Desplegar barra lateral" : "Plegar barra lateral");
    sidebarToggle.setAttribute("title", collapsed ? "Desplegar barra lateral" : "Plegar barra lateral");
  });

  document.getElementById("theme-toggle").addEventListener("click", function () {
    var nextTheme = document.documentElement.dataset.theme === "dark" ? "light" : "dark";
    app.saveTheme(nextTheme);
  });

  document.getElementById("logout-button").addEventListener("click", function () {
    window.MercadoAuth.logout();
  });

  var accountAvatar = document.getElementById("account-avatar");
  var accountMenu = document.getElementById("account-menu");
  var accountMenuClose = document.getElementById("account-menu-close");

  function closeAccountMenu() {
    accountMenu.hidden = true;
    accountAvatar.setAttribute("aria-expanded", "false");
  }

  accountAvatar.addEventListener("click", function (event) {
    event.stopPropagation();
    var opening = accountMenu.hidden;
    accountMenu.hidden = !opening;
    accountAvatar.setAttribute("aria-expanded", opening ? "true" : "false");
  });
  accountMenuClose.addEventListener("click", closeAccountMenu);
  window.MercadoAuth.getAccountInfo().then(function (account) {
    document.getElementById("account-name").textContent = account.name;
    document.getElementById("account-email").textContent = account.email;
    document.getElementById("store-title").textContent = account.businessName;
    document.getElementById("store-avatar").textContent =
      account.businessName.trim().charAt(0).toLocaleUpperCase() || "M";
  });
  document.getElementById("switch-account").addEventListener("click", function () {
    window.MercadoAuth.logout();
  });
  document.getElementById("account-logout").addEventListener("click", function () {
    window.MercadoAuth.logout();
  });
  document.addEventListener("click", function (event) {
    if (!event.target.closest(".account-menu-wrap")) closeAccountMenu();
  });

  document.addEventListener("keydown", function (event) {
    if (event.key === "Escape") document.getElementById("modal-root").innerHTML = "";
    if (event.key === "Escape" && document.getElementById("account-menu")) closeAccountMenu();
    if (event.key === "Escape" && sidebar.classList.contains("open")) {
      closeMobileSidebar();
    }
    if (app.page === "pos" && event.key === "Enter" && event.target.id === "pos-search") {
      event.preventDefault();
      var barcode = event.target.value.trim();
      if (!barcode) return;
      var exact = app.state.products.find(function (product) {
        return app.inventoryType(product) === "sale" && product.barcode === barcode && product.stock > 0;
      });
      var matches = app.state.products.filter(function (product) {
        var searchable = product.name + " " + product.barcode + " " + product.category;
        return app.inventoryType(product) === "sale" &&
          app.normalizeSearch(searchable).indexOf(app.normalizeSearch(barcode)) !== -1 && product.stock > 0;
      });

      if (exact || matches.length === 1) {
        app.addToCart(exact ? exact.id : matches[0].id);
        app.searchTerm = "";
        app.render();
        var scanner = document.getElementById("pos-search");
        if (scanner) scanner.focus();
      } else if (!matches.length) {
        app.notify("No se encontró el producto escaneado.");
      }
    }

    if (app.page === "pos" && event.key === "/" && !/INPUT|TEXTAREA/.test(document.activeElement.tagName)) {
      event.preventDefault();
      var search = document.getElementById("pos-search");
      if (search) search.focus();
    }
  });

  app.loadTheme();
  app.startDataLoad();
  app.initializeExchangeRate();
})(window.MercadoApp);
