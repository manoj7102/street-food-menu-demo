import { useCallback, useEffect, useRef, useState } from "react";
import { createOrderEventSubscription, createOrderPolling, orderEventMessage, redirectAfterSessionExpired } from "./order-events.js";
import { adminOrderCustomerLabel, adminOrderStatusLabel, canAdminCancelOrder, countNewDeliveryOrders, nextOrderStatus } from "./admin-orders.js";
import { settingsFormPayload, taxRateInputToBps } from "./admin-settings.js";
import { createMenuImagePreview, MENU_IMAGE_ACCEPT, saveMenuProduct, uploadMenuImage, validateMenuImage } from "./admin-menu-image.js";

const CATEGORIES = [
  ["vadapav", "Vada pav"],
  ["snacks", "Snacks & chaat"],
  ["drinks", "Drinks"],
  ["sandwiches", "Sandwiches"],
];
const money = (amount) => `₹${Number(amount).toLocaleString("en-IN")}`;
const blankProduct = () => ({ name: "", category: "vadapav", description: "", price: "", image: "" });

async function readJson(response) {
  try { return await response.json(); } catch { return {}; }
}

export default function Admin() {
  const [session, setSession] = useState(null);
  const [loading, setLoading] = useState(true);
  const [section, setSection] = useState("orders");
  const [items, setItems] = useState([]);
  const [orders, setOrders] = useState([]);
  const [settings, setSettings] = useState({ isOpen: true, customerOrderingEnabled: true, deliveryFee: 0, minimumOrder: 0, taxRateBps: 0, deliveryPincodes: [] });
  const [settingsDirty, setSettingsDirty] = useState(false);
  const settingsDirtyRef = useRef(false);
  const [product, setProduct] = useState(blankProduct());
  const [editingId, setEditingId] = useState("");
  const [imageFile, setImageFile] = useState(null);
  const [imagePreview, setImagePreview] = useState(null);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [busy, setBusy] = useState(false);
  const [liveConnected, setLiveConnected] = useState(false);
  const [notificationPermission, setNotificationPermission] = useState(() => globalThis.Notification?.permission || "unsupported");
  const imageInputRef = useRef(null);

  useEffect(() => {
    document.title = "Admin · King Vadapav";
  }, []);

  useEffect(() => () => imagePreview?.dispose(), [imagePreview]);

  const load = useCallback(async () => {
    setError("");
    try {
      const sessionResponse = await fetch("/api/session", { credentials: "same-origin", cache: "no-store" });
      const sessionData = sessionResponse.ok ? await readJson(sessionResponse) : {};
      setSession(sessionData);
      if (!sessionData.authenticated || !sessionData.isAdmin) return;
      const [menuResponse, ordersResponse, settingsResponse] = await Promise.all([
        fetch("/api/admin/menu", { credentials: "same-origin", cache: "no-store" }),
        fetch("/api/admin/orders", { credentials: "same-origin", cache: "no-store" }),
        fetch("/api/admin/settings", { credentials: "same-origin", cache: "no-store" }),
      ]);
      const [menuData, orderData, settingsData] = await Promise.all([readJson(menuResponse), readJson(ordersResponse), readJson(settingsResponse)]);
      if (!menuResponse.ok || !ordersResponse.ok || !settingsResponse.ok) throw new Error(menuData.error || orderData.error || settingsData.error || "Admin data could not be loaded.");
      setItems(menuData.items || []);
      setOrders(orderData.orders || []);
      if (!settingsDirtyRef.current) setSettings((current) => ({ ...current, ...(settingsData.settings || {}) }));
    } catch (loadError) {
      setError(loadError.message || "Admin data could not be loaded.");
    } finally {
      setLoading(false);
    }
  }, []);

  const refreshOrders = useCallback(async () => {
    const response = await fetch("/api/admin/orders", { credentials: "same-origin", cache: "no-store" });
    if (response.status === 401) {
      setLiveConnected(false);
      setSession({ authenticated: false, isAdmin: false });
      setOrders([]);
      redirectAfterSessionExpired("admin");
      return;
    }
    const result = await readJson(response);
    if (!response.ok) throw new Error(result.error || "Orders could not be refreshed.");
    setOrders(Array.isArray(result.orders) ? result.orders : []);
  }, []);

  useEffect(() => { void load(); }, [load]);

  useEffect(() => {
    if (!session?.authenticated || !session.isAdmin) return undefined;
    return createOrderEventSubscription({
      onConnectionChange: (connected) => {
        setLiveConnected(connected);
        if (connected) void refreshOrders().catch((error) => setError(error.message));
      },
      onEvent: (event) => {
        const message = orderEventMessage(event, { isAdmin: true });
        setNotice(message);
        void refreshOrders().catch((error) => setError(error.message));
        if (globalThis.Notification?.permission === "granted" && document.hidden) {
          try { new globalThis.Notification("King Vadapav", { body: message, tag: event.order?.id || event.type }); } catch { /* Keep the in-page alert if desktop alerts fail. */ }
        }
      },
      onSessionExpired: () => {
        setLiveConnected(false);
        setSession({ authenticated: false, isAdmin: false });
        setItems([]);
        setOrders([]);
        redirectAfterSessionExpired("admin");
      },
    });
  }, [session?.authenticated, session?.isAdmin, refreshOrders]);

  useEffect(() => {
    if (!session?.authenticated || !session.isAdmin) return undefined;
    return createOrderPolling({ onPoll: refreshOrders });
  }, [session?.authenticated, session?.isAdmin, refreshOrders]);

  const enableNotifications = async () => {
    if (!globalThis.Notification) {
      setNotice("Desktop notifications are not supported in this browser.");
      return;
    }
    const permission = await globalThis.Notification.requestPermission();
    setNotificationPermission(permission);
    setNotice(permission === "granted" ? "Desktop order alerts enabled." : "Desktop order alerts were not enabled.");
  };

  const request = async (url, method, body) => {
    const response = await fetch(url, {
      method,
      credentials: "same-origin",
      headers: body ? { "Content-Type": "application/json" } : undefined,
      body: body ? JSON.stringify(body) : undefined,
    });
    const result = await readJson(response);
    if (!response.ok) throw Object.assign(new Error(result.error || "The change could not be saved."), { status: response.status, code: result.code });
    return result;
  };

  const saveProduct = async (event) => {
    event.preventDefault();
    const imageError = validateMenuImage(imageFile, { required: !editingId || !product.image });
    if (imageError) { setError(imageError); setNotice(""); return; }
    setBusy(true); setError(""); setNotice("");
    const wasEditing = Boolean(editingId);
    try {
      await saveMenuProduct({ editingId, product, imageFile, requestJson: request, uploadImage: uploadMenuImage });
      resetProductForm();
      setNotice(wasEditing ? "Menu item updated." : "Menu item added.");
      await load();
    } catch (saveError) {
      if (saveError.savedItemId) setEditingId(saveError.savedItemId);
      setError(saveError.message);
    }
    finally { setBusy(false); }
  };

  const resetProductForm = () => {
    setProduct(blankProduct());
    setEditingId("");
    setImageFile(null);
    setImagePreview(null);
    if (imageInputRef.current) imageInputRef.current.value = "";
  };

  const selectProductImage = (event) => {
    const file = event.target.files?.[0] || null;
    const imageError = validateMenuImage(file, { required: !editingId || !product.image });
    if (imageError) {
      setError(imageError);
      setImageFile(null);
      setImagePreview(null);
      event.target.value = "";
      return;
    }
    setError("");
    setImageFile(file);
    setImagePreview(file ? createMenuImagePreview(file) : null);
  };

  const editProduct = (item) => {
    setEditingId(item.id);
    setProduct({ name: item.name, category: item.category, description: item.description || "", price: String(item.price), image: item.image || "" });
    setImageFile(null);
    setImagePreview(null);
    if (imageInputRef.current) imageInputRef.current.value = "";
    document.querySelector("#admin-product-name")?.focus();
  };

  const toggleAvailability = async (item) => {
    setError(""); setNotice("");
    try {
      await request(`/api/admin/menu/${encodeURIComponent(item.id)}`, "PATCH", { availableForOrder: !item.availableForOrder });
      setNotice(`${item.name} is ${item.availableForOrder ? "unavailable" : "available"} for ordering.`);
      await load();
    } catch (toggleError) { setError(toggleError.message); }
  };

  const archiveItem = async (item) => {
    setError(""); setNotice("");
    try {
      if (item.active) await request(`/api/admin/menu/${encodeURIComponent(item.id)}`, "DELETE");
      else await request(`/api/admin/menu/${encodeURIComponent(item.id)}`, "PATCH", { active: true });
      setNotice(item.active ? `${item.name} removed from the customer menu.` : `${item.name} restored to the customer menu.`);
      await load();
    } catch (archiveError) { setError(archiveError.message); }
  };

  const updateStatus = async (order) => {
    const nextStatus = nextOrderStatus(order.status, order.orderMode);
    if (!nextStatus) return;
    setError(""); setNotice("");
    try {
      await request(`/api/admin/orders/${encodeURIComponent(order.id)}/status`, "PATCH", { status: nextStatus });
      setNotice(`${order.orderNumber} moved to ${nextStatus}.`);
      await load();
    } catch (statusError) { setError(statusError.message); }
  };

  const cancelOrder = async (order) => {
    if (!canAdminCancelOrder(order.status, order.orderMode) || !window.confirm(`Cancel ${order.orderNumber}? The customer will see it as Cancelled.`)) return;
    setError(""); setNotice("");
    try {
      await request(`/api/admin/orders/${encodeURIComponent(order.id)}`, "DELETE");
      setNotice(`${order.orderNumber} cancelled.`);
      await load();
    } catch (cancelError) { setError(cancelError.message); }
  };

  const saveSettings = async (event) => {
    event.preventDefault(); setBusy(true); setError(""); setNotice("");
    try {
      const result = await request("/api/admin/settings", "PATCH", settingsFormPayload(settings));
      if (result.settings) setSettings(result.settings);
      settingsDirtyRef.current = false;
      setSettingsDirty(false);
      setNotice("Store settings saved.");
    } catch (settingsError) {
      if (settingsError.status === 409 && settingsError.code === "SETTINGS_CHANGED") {
        try {
          const latest = await request("/api/admin/settings", "GET");
          setSettings(latest.settings);
          settingsDirtyRef.current = false;
          setSettingsDirty(false);
          setError("Store settings changed in another session. The latest settings are loaded. Review them before saving again.");
        } catch (reloadError) { setError(`Settings changed. ${reloadError.message} Retry before saving.`); }
      } else setError(settingsError.message);
    }
    finally { setBusy(false); }
  };

  const updateSettings = (draft) => {
    if (busy) return;
    settingsDirtyRef.current = true;
    setSettingsDirty(true);
    setSettings(draft);
  };

  const logOut = async () => {
    await request("/api/auth/logout", "POST", {});
    window.location.assign("/");
  };

  if (loading) return <main className="admin-shell"><p>Loading admin portal…</p></main>;
  if (!session?.authenticated) return <main className="admin-shell"><a href="/">← Back to menu</a><section className="admin-lock"><p className="eyebrow eyebrow--dark">STORE ADMIN</p><h1>Sign in to <em>continue.</em></h1><p>Use the administrator phone number to open the dashboard.</p><a className="button button--green" href="/login.html?next=admin">Sign in with phone →</a></section></main>;
  if (!session.isAdmin) return <main className="admin-shell"><a href="/">← Back to menu</a><section className="admin-lock"><p className="eyebrow eyebrow--dark">STORE ADMIN</p><h1>Admin access <em>required.</em></h1><p>This signed-in account is not on the store administrator allowlist.</p><button className="button button--green" type="button" onClick={logOut}>Log out</button></section></main>;

  const activeCount = items.filter((item) => item.active).length;
  const newCount = countNewDeliveryOrders(orders);
  return <div className="admin-page">
    <header className="admin-header"><a className="admin-brand" href="/" aria-label="King Vadapav home"><img className="admin-brand__logo" src="/assets/brand/king-vadapav-256.png" alt="" /><span>King <b>Vadapav</b><small>STORE DASHBOARD</small></span></a><div><a href="/">View customer site ↗</a><button type="button" onClick={logOut}>Log out</button></div></header>
    <main className="admin-shell">
      <div className="admin-welcome"><div><p className="eyebrow eyebrow--dark">MANAGE YOUR STORE</p><h1>Good day, <em>Manoj.</em></h1><p>Update your menu, check incoming orders and set delivery rules. <strong>{liveConnected ? "Live updates connected." : "Live updates reconnecting…"}</strong></p></div><div className="admin-live-actions">{notificationPermission !== "granted" && <button className="admin-refresh" type="button" onClick={() => void enableNotifications()}>Enable desktop alerts</button>}<button className="admin-refresh" type="button" onClick={() => void load()}>↻ Refresh</button></div></div>
      <div className="admin-stats"><article><small>Listed items</small><b>{activeCount}</b></article><article><small>Orders</small><b>{orders.length}</b></article><article><small>New orders</small><b>{newCount}</b></article><article><small>Store status</small><b>{settings.isOpen ? "Open" : "Closed"}</b></article></div>
      <nav className="admin-tabs" aria-label="Admin sections">
        {[["orders", "Orders"], ["menu", "Menu & prices"], ["settings", "Delivery settings"]].map(([key, label]) => <button key={key} className={section === key ? "is-active" : ""} type="button" onClick={() => setSection(key)}>{label}</button>)}
      </nav>
      {error && <p className="admin-alert admin-alert--error" role="alert">{error}</p>}
      {notice && <p className="admin-alert" role="status">{notice}</p>}

      {section === "orders" && <section className="admin-section"><div className="admin-section-heading"><div><h2>Incoming orders</h2><p>Move each order through its delivery status.</p></div></div>
        {!orders.length ? <div className="admin-empty">There are no orders yet.</div> : <div className="admin-order-list">{orders.map((order) => <article className="admin-order" key={order.id}>
          <div className="admin-order__top"><div><strong>{order.orderNumber}</strong><small>{new Date(order.createdAt).toLocaleString("en-IN", { dateStyle: "medium", timeStyle: "short" })}</small></div><span>{adminOrderStatusLabel(order)}</span></div>
          <div className="admin-order__customer"><b>{adminOrderCustomerLabel(order)}</b><a href={`tel:${order.phone}`}>{order.phone}</a>{order.deliveryAddress && <p>{order.deliveryAddress}</p>}</div>
          <ul>{order.items.map((item) => <li key={`${order.id}-${item.id}`}>{item.name} × {item.quantity}<b>{money(item.lineTotalPaise / 100)}</b></li>)}</ul>
          <div className="admin-order__total"><span>{order.paymentMethod || "Cash on delivery"}</span><b>{money(order.totalPaise / 100)}</b></div>
          <div className="admin-order__actions">
            {nextOrderStatus(order.status, order.orderMode) && <button type="button" className="button button--green" onClick={() => void updateStatus(order)}>Mark {nextOrderStatus(order.status, order.orderMode)} →</button>}
            {canAdminCancelOrder(order.status, order.orderMode) && <button type="button" className="admin-order__cancel" onClick={() => void cancelOrder(order)}>Cancel order</button>}
          </div>
        </article>)}</div>}
      </section>}

      {section === "menu" && <section className="admin-section admin-menu-layout"><div className="admin-product-list"><div className="admin-section-heading"><div><h2>Menu items</h2><p>Availability keeps an item visible while preventing checkout.</p></div></div>
        {items.map((item) => <article className={`admin-product${!item.active ? " is-archived" : ""}`} key={item.id}><div><strong>{item.name}</strong><small>{CATEGORIES.find(([key]) => key === item.category)?.[1] || item.category} · {money(item.price)} · {item.pendingImage ? "Needs image" : item.availableForOrder ? "Orderable" : "Unavailable"} {!item.active && !item.pendingImage && "· Archived"}</small></div><div className="admin-product__actions"><button type="button" onClick={() => void toggleAvailability(item)} disabled={!item.active || item.pendingImage}>{item.availableForOrder ? "Disable" : "Enable"}</button><button type="button" onClick={() => editProduct(item)}>{item.pendingImage ? "Add image" : "Edit"}</button>{!item.pendingImage && <button type="button" onClick={() => void archiveItem(item)}>{item.active ? "Delete" : "Restore"}</button>}</div></article>)}
      </div><form className="admin-form" onSubmit={saveProduct}><p className="eyebrow eyebrow--dark">{editingId ? "EDIT ITEM" : "ADD TO MENU"}</p><h2>{editingId ? "Update item" : "New item"}</h2>
        <label htmlFor="admin-product-name">Name<input id="admin-product-name" required minLength="2" maxLength="80" value={product.name} onChange={(event) => setProduct({ ...product, name: event.target.value })} /></label>
        <label>Category<select value={product.category} onChange={(event) => setProduct({ ...product, category: event.target.value })}>{CATEGORIES.map(([key, label]) => <option value={key} key={key}>{label}</option>)}</select></label>
        <label>Price (₹)<input type="number" min="0.01" max="50000" step="0.01" required value={product.price} onChange={(event) => setProduct({ ...product, price: event.target.value })} /></label>
        <label>Description<textarea maxLength="300" value={product.description} onChange={(event) => setProduct({ ...product, description: event.target.value })} /></label>
        <label htmlFor="admin-product-image">Item image <small id="admin-product-image-help">JPEG, PNG or WebP · maximum 5 MB{editingId && product.image ? " · leave empty to keep the current image" : ""}</small><input ref={imageInputRef} id="admin-product-image" type="file" accept={MENU_IMAGE_ACCEPT} required={!editingId || !product.image} aria-describedby="admin-product-image-help" onChange={selectProductImage} /></label>
        {(imagePreview?.url || product.image) && <figure className="admin-image-preview"><img src={imagePreview?.url || product.image} alt={`Preview for ${product.name || "menu item"}`} /><figcaption>{imageFile ? imageFile.name : "Current saved image"}</figcaption></figure>}
        <div className="admin-form__actions"><button className="button button--green" type="submit" disabled={busy}>{busy ? "Saving…" : editingId ? "Save changes" : "Add item"}</button>{editingId && <button type="button" onClick={resetProductForm}>Cancel</button>}</div>
      </form></section>}

      {section === "settings" && <section className="admin-section"><form className="admin-form admin-settings" onSubmit={saveSettings}><p className="eyebrow eyebrow--dark">STORE CONFIGURATION</p><h2>Delivery settings</h2>
        {settingsDirty && <p role="status">You have unsaved settings changes.</p>}
        <label className="admin-switch"><input disabled={busy} type="checkbox" checked={Boolean(settings.isOpen)} onChange={(event) => updateSettings({ ...settings, isOpen: event.target.checked })} /><span><b>Accept orders</b><small>Closing the store prevents checkout but keeps the menu visible.</small></span></label>
        <label className="admin-switch"><input disabled={busy} type="checkbox" checked={Boolean(settings.customerOrderingEnabled)} onChange={(event) => updateSettings({ ...settings, customerOrderingEnabled: event.target.checked })} /><span><b>Customer ordering</b><small>When disabled, customers can save and print a priced order without delivery or COD.</small></span></label>
        <label>Delivery fee (₹)<input disabled={busy} type="number" min="0" max="5000" step="0.01" value={settings.deliveryFee} onChange={(event) => updateSettings({ ...settings, deliveryFee: event.target.value })} /></label>
        <label>Minimum order (₹)<input disabled={busy} type="number" min="0" max="50000" step="0.01" value={settings.minimumOrder} onChange={(event) => updateSettings({ ...settings, minimumOrder: event.target.value })} /></label>
        <label>Tax rate (%)<input disabled={busy} type="number" min="0" max="28" step="0.01" value={Number(settings.taxRateBps || 0) / 100} onChange={(event) => updateSettings({ ...settings, taxRateBps: taxRateInputToBps(event.target.value) })} /></label>
        <label>Delivery PIN codes <small>Leave empty to allow all areas, or separate PINs with commas.</small><textarea disabled={busy} placeholder="332404, 302001" value={Array.isArray(settings.deliveryPincodes) ? settings.deliveryPincodes.join(", ") : settings.deliveryPincodes} onChange={(event) => updateSettings({ ...settings, deliveryPincodes: event.target.value })} /></label>
        <button className="button button--green" type="submit" disabled={busy}>{busy ? "Saving…" : "Save delivery settings"} →</button>
      </form></section>}
    </main>
  </div>;
}
