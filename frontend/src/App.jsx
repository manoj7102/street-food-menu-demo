import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { calculateCart, changeQuantity, filterMenu, MAX_CART_PRODUCTS, minimumOrderablePrice, normalizeCart } from "./cart.js";
import { createCheckoutAttemptTracker, withCheckoutIdempotency } from "./checkout-idempotency.js";
import { calculateCheckoutQuote, refreshAfterQuoteChange, withExpectedTotal } from "./checkout-quote.js";
import { checkoutReturnLocation, selectCheckoutAddress } from "./checkout-return.js";
import {
  buildCheckoutRequest,
  customerOrderMode,
  displayedOrderStatus,
  printableReceipt,
  refreshAfterOrderModeChange,
} from "./customer-ordering-mode.js";
import { createOrderEventSubscription, createOrderPolling, orderEventMessage } from "./order-events.js";
import { createMenuPolling, loadMenuItems } from "./menu-loader.js";
import { activateModalFocus } from "./modal-focus.js";

const CART_KEY = "street-food-menu-cart";
const MENU_CATEGORIES = [
  { key: "vadapav", title: "Vada pav", label: "Street-food favourite" },
  { key: "snacks", title: "Snacks & chaat", label: "Crispy snack" },
  { key: "drinks", title: "Drinks", label: "Refreshing drink" },
  { key: "sandwiches", title: "Sandwiches", label: "Grilled sandwich" },
];
const money = (amount) => `₹${Number(amount).toLocaleString("en-IN")}`;
const readStoredCart = () => {
  try {
    const value = JSON.parse(localStorage.getItem(CART_KEY) || "{}");
    return value && typeof value === "object" && !Array.isArray(value) ? value : {};
  } catch {
    return {};
  }
};

async function readJson(response) {
  try { return await response.json(); } catch { return {}; }
}

function Brand({ footer = false }) {
  return <a className={`brand${footer ? " brand--footer" : ""}`} href="#top" aria-label="King Vadapav home">
    <img className="brand__logo" src="/assets/brand/king-vadapav-256.png" alt="" />
    <span className="brand__name">King<br /><b>Vadapav</b></span>
  </a>;
}

function MenuCard({ item, quantity, onChange }) {
  const category = MENU_CATEGORIES.find((entry) => entry.key === item.category);
  return <article className="menu-card">
    <div className="menu-card__photo"><img src={item.image} alt={item.name} loading="lazy" decoding="async" /></div>
    <div className="menu-card__body">
      <div className="menu-card__line"><h4>{item.name}</h4><span className="menu-card__price">{money(item.price)}</span></div>
      <p>{item.description}</p>
      <div className="menu-card__footer">
        <span className="menu-card__hint">{category?.label || "Street-food favourite"}</span>
        <div className="menu-card__action">
          {item.availableForOrder === false ? <span className="unavailable-badge">Unavailable</span> : quantity > 0 ? <div className="quantity-control">
            <button type="button" aria-label={`Remove one ${item.name}`} onClick={() => onChange(item.id, -1)}>−</button>
            <span>{quantity}</span>
            <button type="button" aria-label={`Add one more ${item.name}`} onClick={() => onChange(item.id, 1)}>+</button>
          </div> : <button className="add-button" type="button" aria-label={`Add ${item.name} to your order`} onClick={() => onChange(item.id, 1)}>+ Add</button>}
        </div>
      </div>
    </div>
  </article>;
}

export default function App() {
  const [menu, setMenu] = useState([]);
  const [cart, setCart] = useState(readStoredCart);
  const [activeFilter, setActiveFilter] = useState("all");
  const [query, setQuery] = useState("");
  const [customer, setCustomer] = useState(null);
  const [isAdmin, setIsAdmin] = useState(false);
  const [sessionLoading, setSessionLoading] = useState(true);
  const [orders, setOrders] = useState([]);
  const [ordersOpen, setOrdersOpen] = useState(false);
  const [ordersLoading, setOrdersLoading] = useState(false);
  const [ordersError, setOrdersError] = useState("");
  const [addresses, setAddresses] = useState([]);
  const [addressesLoading, setAddressesLoading] = useState(true);
  const [addressesError, setAddressesError] = useState("");
  const [sessionError, setSessionError] = useState("");
  const [checkoutOpen, setCheckoutOpen] = useState(false);
  const [checkoutName, setCheckoutName] = useState("");
  const [checkoutAddressId, setCheckoutAddressId] = useState("");
  const [checkoutFulfillmentType, setCheckoutFulfillmentType] = useState("");
  const [checkoutError, setCheckoutError] = useState("");
  const [checkoutSubmitting, setCheckoutSubmitting] = useState(false);
  const [printReceiptOrder, setPrintReceiptOrder] = useState(null);
  const [receiptError, setReceiptError] = useState("");
  const [toast, setToast] = useState("");
  const [menuLoading, setMenuLoading] = useState(true);
  const [storeLoading, setStoreLoading] = useState(true);
  const publicRefreshRef = useRef(null);
  const sessionEpochRef = useRef(0);
  const currentCustomerRef = useRef(null);
  const [storeSettings, setStoreSettings] = useState({ isOpen: true, customerOrderingEnabled: true, deliveryFee: 0, minimumOrder: 0, taxRateBps: 0, deliveryPincodes: [] });
  const checkoutAttemptTracker = useMemo(() => createCheckoutAttemptTracker(), []);

  const summary = useMemo(() => calculateCart(menu, cart), [menu, cart]);
  const checkoutQuote = useMemo(
    () => calculateCheckoutQuote(summary.total, storeSettings),
    [summary.total, storeSettings.customerOrderingEnabled, storeSettings.deliveryFee, storeSettings.taxRateBps],
  );
  const deliveryFee = checkoutQuote.deliveryFeePaise / 100;
  const taxAmount = checkoutQuote.taxPaise / 100;
  const grandTotal = checkoutQuote.totalPaise / 100;
  const orderMode = customerOrderMode(storeSettings);
  const isPrintMode = orderMode === "print";
  const visibleItems = useMemo(() => filterMenu(menu, { category: activeFilter, query }), [menu, activeFilter, query]);
  const menuMinimumPrice = useMemo(() => minimumOrderablePrice(menu), [menu]);

  const showToast = useCallback((message) => setToast(message), []);

  const invalidateSession = useCallback(() => {
    // Invalidate requests immediately, before React commits the signed-out UI.
    sessionEpochRef.current += 1;
    currentCustomerRef.current = null;
    setCustomer(null);
    setIsAdmin(false);
    setSessionLoading(false);
    setSessionError("");
    setOrders([]);
    setOrdersError("");
    setOrdersOpen(false);
    setOrdersLoading(false);
    setAddresses([]);
    setAddressesError("");
    setAddressesLoading(false);
    setCheckoutOpen(false);
    setCheckoutName("");
    setCheckoutAddressId("");
    setCheckoutFulfillmentType("");
    setCheckoutError("");
    setCheckoutSubmitting(false);
    setPrintReceiptOrder(null);
    setReceiptError("");
    setToast("");
  }, []);

  const reloadCheckoutMenu = useCallback(async (isCurrent = () => true) => {
    const items = await loadMenuItems();
    if (isCurrent()) setMenu(items);
    return items;
  }, []);

  const reloadCheckoutSettings = useCallback(async (isCurrent = () => true) => {
    const response = await fetch("/api/store", { cache: "no-store" });
    if (!isCurrent()) return undefined;
    const result = await readJson(response);
    if (!isCurrent()) return undefined;
    if (!response.ok || !result.settings) throw new Error("Store settings could not be refreshed.");
    setStoreSettings((current) => ({ ...current, ...result.settings }));
    return result.settings;
  }, []);

  const refreshPublicMenu = useCallback(() => {
    if (publicRefreshRef.current) return publicRefreshRef.current;
    publicRefreshRef.current = Promise.allSettled([reloadCheckoutMenu(), reloadCheckoutSettings()])
      .finally(() => {
        setMenuLoading(false);
        setStoreLoading(false);
        publicRefreshRef.current = null;
      });
    return publicRefreshRef.current;
  }, [reloadCheckoutMenu, reloadCheckoutSettings]);

  const loadOrders = useCallback(async () => {
    if (!customer || currentCustomerRef.current?.phone !== customer.phone) return;
    const epoch = sessionEpochRef.current;
    const isCurrent = () => epoch === sessionEpochRef.current;
    setOrdersLoading(true);
    setOrdersError("");
    try {
      const response = await fetch("/api/orders", { credentials: "same-origin", cache: "no-store" });
      if (!isCurrent()) return;
      if (response.status === 401) {
        invalidateSession();
        return;
      }
      const result = await readJson(response);
      if (!isCurrent()) return;
      if (!response.ok) throw new Error(result.error || "Your orders could not be loaded.");
      setOrders(Array.isArray(result.orders) ? result.orders : []);
    } catch (error) {
      if (isCurrent()) setOrdersError(error.message || "Your orders could not be loaded.");
    } finally {
      if (isCurrent()) setOrdersLoading(false);
    }
  }, [customer, invalidateSession]);

  const loadAddresses = useCallback(async () => {
    if (!customer) {
      if (currentCustomerRef.current) return;
      setAddresses([]);
      setAddressesLoading(false);
      return;
    }
    if (currentCustomerRef.current?.phone !== customer.phone) return;
    const epoch = sessionEpochRef.current;
    const isCurrent = () => epoch === sessionEpochRef.current;
    setAddressesLoading(true);
    setAddressesError("");
    try {
      const response = await fetch("/api/addresses", { credentials: "same-origin", cache: "no-store" });
      if (!isCurrent()) return;
      if (response.status === 401) { invalidateSession(); return; }
      const result = await readJson(response);
      if (!isCurrent()) return;
      if (!response.ok) throw new Error(result.error || "Your addresses could not be loaded.");
      setAddresses(Array.isArray(result.addresses) ? result.addresses : []);
    } catch (error) { if (isCurrent()) setAddressesError(error.message || "Your addresses could not be loaded."); }
    finally { if (isCurrent()) setAddressesLoading(false); }
  }, [customer, invalidateSession]);

  const loadSession = useCallback(async () => {
    const epoch = sessionEpochRef.current;
    const isCurrent = () => epoch === sessionEpochRef.current;
    setSessionLoading(true);
    setSessionError("");
    try {
      const response = await fetch("/api/session", { credentials: "same-origin", cache: "no-store" });
      if (!isCurrent()) return;
      if (response.status === 401) { invalidateSession(); return; }
      const result = await readJson(response);
      if (!isCurrent()) return;
      if (!response.ok) throw new Error(result.error || "Your sign-in status could not be checked.");
      if (!result.authenticated || !result.customer) { invalidateSession(); return; }
      if (currentCustomerRef.current && currentCustomerRef.current.phone !== result.customer.phone) invalidateSession();
      currentCustomerRef.current = result.customer;
      setAddressesLoading(Boolean(result.authenticated));
      setCustomer(result.authenticated ? result.customer : null);
      setIsAdmin(Boolean(result.isAdmin));
    } catch (error) { if (isCurrent()) setSessionError(error.message || "Your sign-in status could not be checked."); }
    finally { if (isCurrent()) setSessionLoading(false); }
  }, [invalidateSession]);

  useEffect(() => {
    void refreshPublicMenu();
    void loadSession();
  }, [loadSession, refreshPublicMenu]);

  useEffect(() => {
    if (customer) void loadAddresses();
    else if (!sessionLoading) {
      setAddresses([]);
      setAddressesLoading(false);
    }
  }, [customer, sessionLoading, loadAddresses]);

  useEffect(() => {
    try { localStorage.setItem(CART_KEY, JSON.stringify(cart)); } catch { /* Browser storage can be disabled. */ }
  }, [cart]);

  useEffect(() => {
    if (menu.length) setCart((current) => normalizeCart(current, menu));
  }, [menu]);

  useEffect(() => createMenuPolling({ onPoll: refreshPublicMenu }), [refreshPublicMenu]);

  useEffect(() => {
    if (ordersOpen && customer) void loadOrders();
  }, [ordersOpen, customer, loadOrders]);

  useEffect(() => {
    if (!ordersOpen || !customer) return undefined;
    return createOrderPolling({ onPoll: loadOrders });
  }, [ordersOpen, customer, loadOrders]);

  useEffect(() => {
    if (!ordersOpen) return undefined;
    const frame = window.requestAnimationFrame(() => document.querySelector("#account")?.scrollIntoView({ behavior: "smooth" }));
    return () => window.cancelAnimationFrame(frame);
  }, [ordersOpen]);

  useEffect(() => {
    if (!customer) return undefined;
    const epoch = sessionEpochRef.current;
    return createOrderEventSubscription({
      onConnectionChange: (connected) => {
        if (connected && epoch === sessionEpochRef.current) void loadOrders();
      },
      onEvent: (event) => {
        if (epoch !== sessionEpochRef.current) return;
        void loadOrders();
        showToast(orderEventMessage(event));
      },
      onSessionExpired: () => {
        if (epoch !== sessionEpochRef.current) return;
        invalidateSession();
        showToast("Your session expired. Log in again to continue.");
      },
    });
  }, [customer, loadOrders, showToast, invalidateSession]);

  useEffect(() => {
    let receiptVisible = Boolean(printReceiptOrder);
    let checkoutVisible = checkoutOpen;
    const handleBack = () => {
      if (receiptVisible) { receiptVisible = false; setPrintReceiptOrder(null); return true; }
      if (checkoutVisible) { checkoutVisible = false; setCheckoutOpen(false); return true; }
      return false;
    };
    window.__kingVadapavHandleBack = handleBack;
    const handleKey = (event) => {
      if (!receiptVisible && !checkoutVisible && (event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "k") {
        event.preventDefault();
        document.querySelector("#menu-search")?.focus();
      }
      if (event.key === "Escape" && handleBack()) event.preventDefault();
    };
    document.addEventListener("keydown", handleKey);
    return () => {
      document.removeEventListener("keydown", handleKey);
      if (window.__kingVadapavHandleBack === handleBack) delete window.__kingVadapavHandleBack;
    };
  }, [checkoutOpen, printReceiptOrder]);

  useEffect(() => {
    if (!toast) return undefined;
    const timer = window.setTimeout(() => setToast(""), 3400);
    return () => window.clearTimeout(timer);
  }, [toast]);

  useEffect(() => { setReceiptError(""); }, [printReceiptOrder]);

  useEffect(() => {
    if (!checkoutOpen && !printReceiptOrder) return undefined;
    const dialog = document.querySelector(printReceiptOrder ? ".print-receipt" : ".checkout-modal");
    return activateModalFocus({
      dialog,
      initialFocus: printReceiptOrder ? null : document.querySelector(isPrintMode ? "input[name='fulfillmentType']" : "#customer-name"),
      restoreFocus: document.querySelector(".header-cart"),
    });
  }, [checkoutOpen, isPrintMode, printReceiptOrder]);

  useEffect(() => {
    const url = new URL(window.location.href);
    if (sessionLoading || menuLoading || storeLoading || sessionError || url.searchParams.get("continue") !== "checkout") return;
    if (customer && !isPrintMode && addressesLoading) return;
    if (customer && !isPrintMode && addressesError) return;

    const requestedAddressId = url.searchParams.get("address") || "";
    window.history.replaceState(null, "", checkoutReturnLocation(url.href));
    if (!summary.count) return;
    if (!customer) {
      window.location.assign("login.html?next=checkout");
      return;
    }
    if (!isPrintMode) {
      const selectedAddress = selectCheckoutAddress(addresses, requestedAddressId);
      setCheckoutAddressId(selectedAddress?.id || "");
      setCheckoutName(selectedAddress?.fullName || customer.name || "");
    }
    setCheckoutError("");
    setCheckoutOpen(true);
  }, [sessionLoading, menuLoading, storeLoading, sessionError, customer, summary.count, isPrintMode, addressesLoading, addressesError, addresses]);

  useEffect(() => {
    const url = new URL(window.location.href);
    if (!sessionLoading && customer && url.searchParams.get("account") === "orders") {
      setOrdersOpen(true);
      void loadOrders();
      url.searchParams.delete("account");
      window.history.replaceState(null, "", `${url.pathname}${url.search}${url.hash}`);
      window.setTimeout(() => document.querySelector("#account")?.scrollIntoView({ behavior: "smooth" }), 0);
    }
  }, [sessionLoading, customer, loadOrders]);

  const updateQuantity = (id, delta) => {
    if (delta > 0 && !cart[id] && Object.keys(cart).length >= MAX_CART_PRODUCTS) {
      showToast("Your bag can contain up to 30 different products. Remove one to add another.");
      return;
    }
    setCart((current) => changeQuantity(current, id, delta));
  };
  const filteredGroups = MENU_CATEGORIES.map((category) => ({
    ...category,
    items: visibleItems.filter((item) => item.category === category.key),
  })).filter((category) => category.items.length);

  const openCheckout = () => {
    if (!summary.count) return;
    if (sessionError) { showToast(sessionError); return; }
    if (sessionLoading) {
      showToast("Checking your sign-in status. Please try again in a moment.");
      return;
    }
    if (!customer) {
      window.location.assign("login.html?next=checkout");
      return;
    }
    if (!isPrintMode) {
      const defaultAddress = addresses.find((address) => address.isDefault) || addresses[0];
      setCheckoutName(customer.name || defaultAddress?.fullName || "");
      setCheckoutAddressId(defaultAddress?.id || "");
    }
    setCheckoutError("");
    setCheckoutOpen(true);
  };

  const submitOrder = async (event) => {
    event.preventDefault();
    const epoch = sessionEpochRef.current;
    const isCurrent = () => epoch === sessionEpochRef.current;
    if (!currentCustomerRef.current) return;
    setCheckoutError("");
    if (!customer) {
      window.location.assign("login.html?next=checkout");
      return;
    }
    if (!isPrintMode && !checkoutAddressId) {
      setCheckoutError("Choose a saved delivery address before placing your order.");
      return;
    }
    if (!event.currentTarget.reportValidity()) return;
    setCheckoutSubmitting(true);
    try {
      const orderPayload = withCheckoutIdempotency(withExpectedTotal(buildCheckoutRequest({
        settings: storeSettings,
        fulfillmentType: checkoutFulfillmentType,
        customerName: checkoutName,
        addressId: checkoutAddressId,
        cart,
        menu,
      }), checkoutQuote), checkoutAttemptTracker);
      const response = await fetch("/api/orders", {
        method: "POST",
        credentials: "same-origin",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(orderPayload),
      });
      if (!isCurrent()) return;
      if (response.status === 401) {
        invalidateSession();
        window.location.assign("login.html?next=checkout");
        return;
      }
      const result = await readJson(response);
      if (!isCurrent()) return;
      if (!response.ok) {
        const quoteMessage = await refreshAfterQuoteChange(result, {
          reloadMenu: () => reloadCheckoutMenu(isCurrent),
          reloadStoreSettings: () => reloadCheckoutSettings(isCurrent),
        });
        if (!isCurrent()) return;
        if (quoteMessage) {
          setCheckoutError(quoteMessage);
          return;
        }
        const modeMessage = await refreshAfterOrderModeChange(result, { reloadStoreSettings: () => reloadCheckoutSettings(isCurrent) });
        if (!isCurrent()) return;
        if (modeMessage) {
          setCheckoutError(modeMessage);
          return;
        }
        throw new Error(result.error || "Your order could not be saved.");
      }
      await loadOrders();
      if (!isCurrent()) return;
      checkoutAttemptTracker.clear(orderPayload.idempotencyKey);
      setCart({});
      setCheckoutFulfillmentType("");
      setCheckoutOpen(false);
      setOrdersOpen(true);
      if (result.order.orderMode === "print") setPrintReceiptOrder(printableReceipt(result.order));
      showToast(result.order.orderMode === "print"
        ? `Order ${result.order.orderNumber} saved. Your receipt is ready to print.`
        : `Order ${result.order.orderNumber} saved · ${result.order.status}.`);
    } catch (error) {
      if (isCurrent()) setCheckoutError(error.message || "Your order could not be saved. Please try again.");
    } finally {
      if (isCurrent()) setCheckoutSubmitting(false);
    }
  };

  const cancelOrder = async (orderId) => {
    if (!window.confirm("Cancel this order? It will stay in your order history as Cancelled.")) return;
    const epoch = sessionEpochRef.current;
    const isCurrent = () => epoch === sessionEpochRef.current;
    try {
      const response = await fetch(`/api/orders/${encodeURIComponent(orderId)}`, { method: "DELETE", credentials: "same-origin" });
      if (!isCurrent()) return;
      if (response.status === 401) { invalidateSession(); return; }
      const result = await readJson(response);
      if (!isCurrent()) return;
      if (!response.ok) throw new Error(result.error || "This order could not be cancelled.");
      await loadOrders();
      if (!isCurrent()) return;
      showToast("Order cancelled.");
    } catch (error) {
      if (isCurrent()) showToast(error.message || "This order could not be cancelled.");
    }
  };

  const logOut = async () => {
    const epoch = sessionEpochRef.current;
    const isCurrent = () => epoch === sessionEpochRef.current;
    try {
      const response = await fetch("/api/auth/logout", {
        method: "POST", credentials: "same-origin",
        headers: { "Content-Type": "application/json" }, body: "{}",
      });
      if (!isCurrent()) return;
      if (!response.ok) {
        const result = await readJson(response);
        if (!isCurrent()) return;
        throw new Error(result.error || "You could not log out. Please try again.");
      }
      invalidateSession();
      window.location.hash = "top";
    } catch (error) { if (isCurrent()) showToast(error.message || "You could not log out. Please try again."); }
  };

  const scrollToCart = () => document.querySelector("#order-panel")?.scrollIntoView({ behavior: "smooth", block: "center" });

  const printReceipt = async () => {
    const epoch = sessionEpochRef.current;
    setReceiptError("");
    try { await window.print(); }
    catch (error) { if (epoch === sessionEpochRef.current) setReceiptError(error.message || "The receipt could not be printed. Please try again on a device with printing support."); }
  };

  return <>
    <div className="announcement"><span className="announcement__dot" /> FRESH STREET-FOOD FAVOURITES</div>
    <header className="site-header">
      <Brand />
      <nav className="desktop-nav" aria-label="Main navigation"><a href="#menu">Menu</a><a href="#about">About</a></nav>
      {!customer ? <a className="header-auth" id="header-login" href="login.html?next=menu">Log in</a> : <>
        {isAdmin && <a className="header-auth header-admin" href="/admin">Admin</a>}
        <button className="header-auth header-auth--button header-account" type="button" onClick={() => setOrdersOpen(true)}>Account</button>
        <a className="header-auth header-addresses" href="addresses.html">Addresses</a>
        <button className="header-auth header-auth--button header-logout" type="button" aria-label={`Log out ${customer.phone}`} onClick={logOut}>Log out</button>
      </>}
      <button className="header-cart" type="button" aria-label="Open your cart" onClick={scrollToCart}>
        <span className="header-cart__label">Your order</span><span className="header-cart__count">{summary.count}</span><span className="header-cart__total">{money(summary.total)}</span>
      </button>
    </header>

    <main id="top">
      {sessionError && <div className="form-error" role="alert">{sessionError} <button type="button" onClick={() => void loadSession()}>Retry sign-in check</button></div>}
      {addressesError && <div className="form-error" role="alert">{addressesError} <button type="button" onClick={() => void loadAddresses()}>Retry addresses</button></div>}
      <section className="hero">
        <div className="hero__copy">
          <p className="eyebrow"><span>MADE FOR THE CRAVING</span></p>
          <h1>Little bites.<br /><em>Big cravings.</em></h1>
          <p className="hero__description">Vada pav, chaat, cool drinks and all your street-food favourites. Pick a bite, find a new favourite and make it a good day.</p>
          <a className="button button--dark" href="#menu">Explore the menu <span aria-hidden="true">↘</span></a>
          <div className="hero__note"><span className="hero__note-icon">✳</span><span>Fresh picks, easy ordering<br /><b>Good food, ready to order</b></span></div>
        </div>
        <div className="hero__photos" aria-label="Street-food photos">
          <div className="hero-photo hero-photo--back"><img src="/assets/menu/cold-coffee.jpg" alt="Iced coffee" /></div>
          <div className="hero-photo hero-photo--side"><img src="/assets/menu/pani-puri.jpg" alt="Pani puri" /></div>
          <div className="hero-photo hero-photo--front"><img src="/assets/menu/garlic-vadapav.jpg" alt="Vada pav" /></div>
          <div className="hero-sticker"><span>FRESH<br />&amp; TASTY</span><b>✦</b></div>
        </div>
        <div className="hero__sun" aria-hidden="true" />
      </section>

      <section className="quick-facts" aria-label="Menu highlights">
        <div><span className="fact-icon">☻</span><span><b>Something for everyone</b><small>Snacks, chaat, drinks &amp; more</small></span></div>
        <div><span className="fact-icon">₹</span><span><b>{menuLoading ? "Loading current prices…" : menuMinimumPrice === null ? "Menu prices coming soon" : `Prices from ${money(menuMinimumPrice)}`}</b><small>Current menu prices shown</small></span></div>
          <div><span className="fact-icon">＋</span><span><b>Make it your own</b><small>Add items to your order</small></span></div>
      </section>

      <section className="menu-area" id="menu">
        <div className="menu-heading"><div>
          <p className="eyebrow eyebrow--dark"><span>THE GOOD STUFF</span></p>
          <h2>Find your <em>favourite.</em></h2>
          <p className="menu-heading__sub">Choose a favourite, see the price, and add it to your order.</p>
        </div>
          <label className="search-box"><span aria-hidden="true">⌕</span><span className="sr-only">Search menu</span>
            <input id="menu-search" type="search" placeholder="Search snacks, drinks…" autoComplete="off" value={query} onChange={(event) => setQuery(event.target.value)} /><kbd>⌘ K</kbd>
          </label>
        </div>
        <div className="filter-row" role="group" aria-label="Filter menu items">
          <button className={`filter-chip${activeFilter === "all" ? " is-active" : ""}`} type="button" onClick={() => setActiveFilter("all")}>Everything <span>{menu.length}</span></button>
          <button className={`filter-chip${activeFilter === "vadapav" ? " is-active" : ""}`} type="button" onClick={() => setActiveFilter("vadapav")}>Vada pav</button>
          <button className={`filter-chip${activeFilter === "snacks" ? " is-active" : ""}`} type="button" onClick={() => setActiveFilter("snacks")}>Snacks &amp; chaat</button>
          <button className={`filter-chip${activeFilter === "drinks" ? " is-active" : ""}`} type="button" onClick={() => setActiveFilter("drinks")}>Drinks</button>
          <button className={`filter-chip${activeFilter === "sandwiches" ? " is-active" : ""}`} type="button" onClick={() => setActiveFilter("sandwiches")}>Sandwiches</button>
        </div>
        <div className="menu-content">
          <div className="menu-list" aria-live="polite">
            {menuLoading ? <p className="no-results">Loading menu…</p> : !menu.length ? <div className="no-results">The menu is being updated. Please check back soon.</div> : !visibleItems.length ? <div className="no-results">No items match that search. Try another snack or clear the filter.</div> : filteredGroups.map((group) => <section className="menu-section" aria-label={`${group.title} menu items`} key={group.key}>
              <div className="menu-section__heading"><h3>{group.title}</h3></div>
              <div className="menu-grid">{group.items.map((item) => <MenuCard item={item} quantity={cart[item.id] || 0} onChange={updateQuantity} key={item.id} />)}</div>
            </section>)}
          </div>
          <aside className="order-panel" id="order-panel" aria-label="Your order">
            <div className="order-panel__top"><span className="order-panel__icon">✳</span><span className="eyebrow eyebrow--dark">YOUR PICK</span></div>
            <h3>Your order</h3><p className="order-panel__intro">The best part is choosing.</p>
            <div className="cart-lines">{menu.filter((item) => cart[item.id] > 0).map((item) => <div className="cart-line" key={item.id}>
              <span className="cart-line__name">{item.name}</span><span className="cart-line__price">{money(item.price * cart[item.id])}</span>
              <div className="cart-line__controls"><span>{cart[item.id]} × {money(item.price)}</span><button className="cart-remove" type="button" aria-label={`Remove ${item.name} from your order`} onClick={() => setCart((current) => ({ ...current, [item.id]: 0 }))}>Remove</button></div>
            </div>)}</div>
            {summary.count === 0 ? <div className="cart-empty"><span>🥡</span><b>Your bag is waiting</b><small>Add a snack to get started.</small></div> : <div className="cart-summary">
              <div><span>Items total</span><b>{money(summary.total)}</b></div>
              {!isPrintMode && <div><span>Delivery</span><b className="free-label">{deliveryFee ? money(deliveryFee) : "Free"}</b></div>}
              {taxAmount > 0 && <div><span>Tax</span><b>{money(taxAmount)}</b></div>}
              <div className="cart-summary__total"><span>Total</span><b>{money(grandTotal)}</b></div>
              {storeSettings.minimumOrder > 0 && summary.total < storeSettings.minimumOrder && <p className="form-error">Minimum order is {money(storeSettings.minimumOrder)}.</p>}
              {!storeSettings.isOpen && <p className="form-error">The store is currently closed and cannot accept orders.</p>}
              <button className="button button--green checkout-button" type="button" onClick={openCheckout} disabled={!storeSettings.isOpen || summary.total < Number(storeSettings.minimumOrder || 0)}>{storeSettings.isOpen ? (isPrintMode ? "Save & print order" : "Continue to details") : "Store closed"} <span>→</span></button>
              <p className="demo-note">{customer
                ? (isPrintMode ? "Your priced order is saved before the receipt opens." : "Cash on delivery · Track the order from your account.")
                : (isPrintMode ? "Sign in to save and print your priced order." : "Sign in to place and track your order.")}</p>
            </div>}
          </aside>
        </div>
      </section>

      {customer && <section className="orders-area account-area" id="account" hidden={!ordersOpen}>
        <div className="orders-heading"><div><p className="eyebrow eyebrow--dark"><span>YOUR ACCOUNT</span></p><h2>Your <em>orders.</em></h2></div><p>Track your saved orders with live status updates.</p></div>
        <nav className="account-tabs" aria-label="Account pages"><button type="button" className="is-active" onClick={() => void loadOrders()}>My orders</button><a href="addresses.html">Addresses</a></nav>
        <div className="order-history" aria-live="polite">
          {ordersError && <p className="form-error" role="alert">{ordersError} <button type="button" onClick={() => void loadOrders()}>Retry orders</button></p>}
          {ordersLoading && !orders.length ? <p className="order-history__empty">Loading your orders…</p> : !orders.length ? (!ordersError && <p className="order-history__empty">You have not placed an order yet.</p>) : orders.map((order) => <article className="saved-order" key={order.id}>
            <div className="saved-order__heading"><strong>{order.orderNumber}</strong><span className="saved-order__status">{displayedOrderStatus(order)}</span></div>
            <p>{order.items.map((item) => `${item.name} × ${item.quantity}`).join(" · ")}</p><b>{money(order.totalPaise / 100)}</b>
            <small>{new Date(order.createdAt).toLocaleString("en-IN", { dateStyle: "medium", timeStyle: "short" })}</small>
            {order.orderMode === "print" && <button className="saved-order__print" type="button" onClick={() => setPrintReceiptOrder(printableReceipt(order))}>Print receipt</button>}
            {order.orderMode !== "print" && order.status === "Order Received" && <button className="saved-order__cancel" type="button" onClick={() => cancelOrder(order.id)}>Cancel order</button>}
          </article>)}
        </div>
      </section>}

      <section className="about-strip" id="about"><span className="about-strip__spark">✳</span>
        <div><p className="eyebrow">MADE FOR THE MIDDAY CRAVING</p><h2>Good snacks.<br /><em>Good mood.</em></h2></div>
        <p className="about-strip__copy">Browse the favourites, build your bag, save delivery addresses, and place or print your order.</p>
        <a href="#menu" className="text-link">Back to the menu <span>↑</span></a>
      </section>
    </main>

    <footer className="site-footer"><Brand footer /><span>King Vadapav, delivered your way</span><a href="#menu">See the menu ↑</a></footer>

    {summary.count > 0 && <div className="mobile-cart-bar"><span><b>{summary.count}</b> items · <strong>{money(summary.total)}</strong></span><button type="button" onClick={scrollToCart}>View bag <span>→</span></button></div>}

    {checkoutOpen && <div className="modal-backdrop checkout-backdrop" onClick={(event) => { if (event.target === event.currentTarget) setCheckoutOpen(false); }}>
      <section className="checkout-modal" role="dialog" aria-modal="true" aria-labelledby="checkout-title" tabIndex={-1}>
        <button className="modal-close" type="button" aria-label="Close checkout" onClick={() => setCheckoutOpen(false)}>×</button>
        <p className="eyebrow eyebrow--dark">{isPrintMode ? "ORDER SUMMARY" : "JUST A FEW DETAILS"}</p>
        <h2 id="checkout-title">{isPrintMode ? <>Review and <em>print.</em></> : <>Where should it <em>go?</em></>}</h2>
        <p className="checkout-copy">{isPrintMode
          ? "We will save this priced order to your account, then open a receipt you can print."
          : "Cash on delivery. You can track each order status from your account."}</p>
        <form noValidate onSubmit={submitOrder}>
          {isPrintMode ? <fieldset className="fulfillment-choice">
            <legend>How will you take this order?</legend>
            <div className="fulfillment-choice__options">
              <label className="fulfillment-option"><input type="radio" name="fulfillmentType" value="parcel" required checked={checkoutFulfillmentType === "parcel"} onChange={(event) => setCheckoutFulfillmentType(event.target.value)} /><span><b>Parcel</b><small>Pack it to take away</small></span></label>
              <label className="fulfillment-option"><input type="radio" name="fulfillmentType" value="dine-in" required checked={checkoutFulfillmentType === "dine-in"} onChange={(event) => setCheckoutFulfillmentType(event.target.value)} /><span><b>Dine-in / Eat here</b><small>Serve it here</small></span></label>
            </div>
          </fieldset> : <>
            <label>Full name<input name="name" id="customer-name" autoComplete="name" minLength="2" maxLength="80" required placeholder="Your name" value={checkoutName} onChange={(event) => setCheckoutName(event.target.value)} /></label>
            <label>Delivery address<select required value={checkoutAddressId} onChange={(event) => { setCheckoutAddressId(event.target.value); const selected = addresses.find((address) => address.id === event.target.value); if (selected && !checkoutName) setCheckoutName(selected.fullName); }}><option value="">Choose a saved address</option>{addresses.map((address) => <option value={address.id} key={address.id}>{address.label} · {address.line1}, {address.city}</option>)}</select></label>
            {addressesError ? <p className="form-error" role="alert">{addressesError} <button type="button" onClick={() => void loadAddresses()}>Retry addresses</button></p> : addresses.length === 0 ? <a className="address-add-prompt" href="addresses.html?add=1&amp;return=checkout">Add a delivery address to continue →</a> : <a className="address-add-prompt" href="addresses.html?return=checkout">Manage saved addresses</a>}
          </>}
          <div className="verified-phone"><span>Verified mobile</span><strong>{customer?.phone || "+91"}</strong></div>
          <div className="checkout-total"><span>Order total</span><strong>{money(grandTotal)}</strong></div>
          {checkoutError && <p className="form-error" role="alert">{checkoutError}</p>}
          <button className="button button--green submit-order" id={isPrintMode ? "save-print-order" : undefined} type="submit" disabled={checkoutSubmitting || (!isPrintMode && !addresses.length) || !storeSettings.isOpen}>{checkoutSubmitting ? "Saving…" : (isPrintMode ? "Save & print order" : "Place order · Cash on delivery")} <span>→</span></button>
        </form>
      </section>
    </div>}

    {printReceiptOrder && <div className="modal-backdrop print-receipt-layer" onClick={(event) => { if (event.target === event.currentTarget) setPrintReceiptOrder(null); }}>
      <section className="print-receipt" role="dialog" aria-modal="true" aria-labelledby="receipt-title" tabIndex={-1}>
        <button className="modal-close receipt-screen-only" type="button" aria-label="Close receipt" onClick={() => setPrintReceiptOrder(null)}>×</button>
        <div className="print-receipt__watermarks" aria-hidden="true">{[0, 1].map((position) => <div className="print-receipt__watermark" key={position}>
          <img src="/assets/brand/king-vadapav-256.png" alt="" />
          <span>King Vadapav<small>Original · {printReceiptOrder.orderNumber}</small></span>
        </div>)}</div>
        <header className="print-receipt__header">
          <img src="/assets/brand/king-vadapav-256.png" alt="" />
          <div><p className="eyebrow eyebrow--dark">ORDER TICKET</p><h2 id="receipt-title">King <em>Vadapav</em></h2></div>
        </header>
        <div className="print-receipt__meta"><span>Order</span><strong>{printReceiptOrder.orderNumber}</strong><span>Saved</span><strong>{new Date(printReceiptOrder.createdAt).toLocaleString("en-IN", { dateStyle: "medium", timeStyle: "short" })}</strong><span>Fulfillment</span><strong>{printReceiptOrder.fulfillmentLabel}</strong></div>
        <ul className="print-receipt__items">{printReceiptOrder.items.map((item) => <li key={`${item.id}-${item.name}`}><span>{item.name}<small>{item.quantity} × {money(item.lineTotalPaise / Math.max(item.quantity, 1) / 100)}</small></span><b>{money(item.lineTotalPaise / 100)}</b></li>)}</ul>
        <div className="print-receipt__totals">
          <div><span>Items total</span><b>{money(printReceiptOrder.subtotalPaise / 100)}</b></div>
          {printReceiptOrder.taxPaise > 0 && <div><span>Tax</span><b>{money(printReceiptOrder.taxPaise / 100)}</b></div>}
          <div className="print-receipt__grand-total"><span>Total</span><b>{money(printReceiptOrder.totalPaise / 100)}</b></div>
        </div>
        <p className="print-receipt__authenticity">Original King Vadapav record · Verify reference <strong>{printReceiptOrder.orderNumber}</strong> against the saved order in the customer or admin account.</p>
        {receiptError && <p className="form-error receipt-screen-only" role="alert">{receiptError}</p>}
        <div className="print-receipt__actions receipt-screen-only"><button className="button button--green" type="button" onClick={printReceipt}>Print receipt</button><button type="button" onClick={() => setPrintReceiptOrder(null)}>Done</button></div>
      </section>
    </div>}
    <div className={`toast${toast ? " is-visible" : ""}`} role="status" aria-live="polite">{toast}</div>
  </>;
}
