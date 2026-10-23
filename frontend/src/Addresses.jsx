import { useCallback, useEffect, useMemo, useState } from "react";

async function readJson(response) {
  try { return await response.json(); } catch { return {}; }
}

function emptyAddress(customer, makeDefault) {
  return {
    label: "Home",
    fullName: customer?.name || "",
    line1: "",
    line2: "",
    city: "",
    state: "",
    postalCode: "",
    isDefault: makeDefault,
  };
}

function Brand() {
  return <a className="brand" href="index.html#top" aria-label="King Vadapav home">
    <img className="brand__logo" src="/assets/brand/king-vadapav-256.png" alt="" />
    <span className="brand__name">King<br /><b>Vadapav</b></span>
  </a>;
}

export default function Addresses() {
  const query = useMemo(() => new URLSearchParams(window.location.search), []);
  const returnToCheckout = query.get("return") === "checkout";
  const openNewAddress = query.get("add") === "1";
  const [customer, setCustomer] = useState(null);
  const [addresses, setAddresses] = useState([]);
  const [addressEditor, setAddressEditor] = useState(null);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [loadAttempt, setLoadAttempt] = useState(0);

  const loginUrl = useMemo(() => {
    const params = new URLSearchParams({ next: "addresses" });
    if (returnToCheckout) params.set("return", "checkout");
    if (openNewAddress) params.set("add", "1");
    return `login.html?${params.toString()}`;
  }, [openNewAddress, returnToCheckout]);

  const redirectToLogin = useCallback(() => window.location.replace(loginUrl), [loginUrl]);

  const loadAddresses = useCallback(async () => {
    const response = await fetch("/api/addresses", { credentials: "same-origin", cache: "no-store" });
    if (response.status === 401) {
      redirectToLogin();
      return [];
    }
    const result = await readJson(response);
    if (!response.ok) throw new Error(result.error || "Your saved addresses could not be loaded.");
    const saved = Array.isArray(result.addresses) ? result.addresses : [];
    setAddresses(saved);
    return saved;
  }, [redirectToLogin]);

  useEffect(() => {
    document.body.classList.add("account-page");
    let active = true;
    const load = async () => {
      setLoading(true);
      setError("");
      try {
        const response = await fetch("/api/session", { credentials: "same-origin", cache: "no-store" });
        const session = await readJson(response);
        if (!active) return;
        if (response.status !== 401 && !response.ok) throw new Error(session.error || "Your account could not be loaded. Please try again.");
        if (!session.authenticated || !session.customer) {
          redirectToLogin();
          return;
        }
        setCustomer(session.customer);
        const saved = await loadAddresses();
        if (active && openNewAddress) setAddressEditor((current) => current || emptyAddress(session.customer, saved.length === 0));
      } catch (loadError) {
        if (active) setError(loadError.message || "Your account could not be loaded. Please try again.");
      } finally {
        if (active) setLoading(false);
      }
    };
    void load();
    return () => {
      active = false;
      document.body.classList.remove("account-page");
    };
  }, [loadAddresses, openNewAddress, redirectToLogin, loadAttempt]);

  useEffect(() => {
    if (!notice) return undefined;
    const timer = window.setTimeout(() => setNotice(""), 3400);
    return () => window.clearTimeout(timer);
  }, [notice]);

  const startNewAddress = () => {
    setError("");
    setAddressEditor(emptyAddress(customer, addresses.length === 0));
  };

  const saveAddress = async (event) => {
    event.preventDefault();
    if (!event.currentTarget.reportValidity()) return;
    setError("");
    setSaving(true);
    try {
      const editing = Boolean(addressEditor.id);
      const response = await fetch(editing ? `/api/addresses/${encodeURIComponent(addressEditor.id)}` : "/api/addresses", {
        method: editing ? "PATCH" : "POST",
        credentials: "same-origin",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(addressEditor),
      });
      if (response.status === 401) {
        redirectToLogin();
        return;
      }
      const result = await readJson(response);
      if (!response.ok) throw new Error(result.error || "The address could not be saved.");
      setAddressEditor(null);
      await loadAddresses();
      setNotice(editing ? "Address updated." : "Address saved.");
    } catch (saveError) {
      setError(saveError.message || "The address could not be saved.");
    } finally {
      setSaving(false);
    }
  };

  const deleteAddress = async (address) => {
    setError("");
    try {
      const response = await fetch(`/api/addresses/${encodeURIComponent(address.id)}`, {
        method: "DELETE",
        credentials: "same-origin",
      });
      if (response.status === 401) {
        redirectToLogin();
        return;
      }
      const result = await readJson(response);
      if (!response.ok) throw new Error(result.error || "The address could not be deleted.");
      if (addressEditor?.id === address.id) setAddressEditor(null);
      await loadAddresses();
      setNotice("Address deleted.");
    } catch (deleteError) {
      setError(deleteError.message || "The address could not be deleted.");
    }
  };

  const makeDefaultAddress = async (address) => {
    setError("");
    try {
      const response = await fetch(`/api/addresses/${encodeURIComponent(address.id)}`, {
        method: "PATCH",
        credentials: "same-origin",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ isDefault: true }),
      });
      if (response.status === 401) {
        redirectToLogin();
        return;
      }
      const result = await readJson(response);
      if (!response.ok) throw new Error(result.error || "The default address could not be changed.");
      await loadAddresses();
      setNotice("Default address updated.");
    } catch (defaultError) {
      setError(defaultError.message || "The default address could not be changed.");
    }
  };

  return <>
    <div className="announcement"><span className="announcement__dot" /> YOUR ORDER, YOUR ACCOUNT</div>
    <header className="site-header account-page-header">
      <Brand />
      <div className="account-page-header__actions">
        {customer && <span className="account-page-phone">{customer.phone}</span>}
        <a className="header-auth" href="index.html#menu">Back to menu</a>
      </div>
    </header>

    <main className="addresses-main">
      <section className="orders-area account-area addresses-page-content" aria-labelledby="addresses-title">
        <div className="orders-heading">
          <div><p className="eyebrow eyebrow--dark"><span>YOUR ACCOUNT</span></p><h1 id="addresses-title">Delivery <em>addresses.</em></h1></div>
          <p>Save several delivery addresses and pick one at checkout.</p>
        </div>
        <nav className="account-tabs" aria-label="Account pages">
          <a href="index.html?account=orders#account">My orders</a>
          <a className="is-active" href="addresses.html" aria-current="page">Addresses</a>
        </nav>

        {error && <p className="form-error" role="alert">{error} <button type="button" onClick={() => setLoadAttempt((attempt) => attempt + 1)}>Retry loading addresses</button></p>}
        {loading ? <p className="order-history__empty">Loading your addresses…</p> : customer && <div className="address-book">
          <div className="address-book__top">
            <p>Saved for <b>{customer.phone}</b>. Addresses are private to your account.</p>
            <button className="button button--green" type="button" onClick={startNewAddress}>+ Add address</button>
          </div>
          {returnToCheckout && <div className="address-return-banner"><span>Choose or add an address, then return to your checkout.</span><a className="button button--dark" href="index.html?continue=checkout#menu">Return to checkout <span>→</span></a></div>}
          {addressEditor && <form className="address-form" onSubmit={saveAddress}>
            <div className="address-form__heading"><h2>{addressEditor.id ? "Edit address" : "New address"}</h2><button type="button" onClick={() => { setAddressEditor(null); setError(""); }}>Cancel</button></div>
            <div className="address-form__grid">
              <label>Label<input required maxLength="30" placeholder="Home, Work…" value={addressEditor.label} onChange={(event) => setAddressEditor({ ...addressEditor, label: event.target.value })} /></label>
              <label>Full name<input required minLength="2" maxLength="80" autoComplete="name" value={addressEditor.fullName} onChange={(event) => setAddressEditor({ ...addressEditor, fullName: event.target.value })} /></label>
              <label className="address-form__wide">House, street and area<input required minLength="3" maxLength="120" autoComplete="street-address" value={addressEditor.line1} onChange={(event) => setAddressEditor({ ...addressEditor, line1: event.target.value })} /></label>
              <label className="address-form__wide">Landmark (optional)<input maxLength="120" value={addressEditor.line2} onChange={(event) => setAddressEditor({ ...addressEditor, line2: event.target.value })} /></label>
              <label>City<input required minLength="2" maxLength="80" autoComplete="address-level2" value={addressEditor.city} onChange={(event) => setAddressEditor({ ...addressEditor, city: event.target.value })} /></label>
              <label>State<input required minLength="2" maxLength="80" autoComplete="address-level1" value={addressEditor.state} onChange={(event) => setAddressEditor({ ...addressEditor, state: event.target.value })} /></label>
              <label>PIN code<input required inputMode="numeric" pattern="[0-9]{6}" maxLength="6" autoComplete="postal-code" value={addressEditor.postalCode} onChange={(event) => setAddressEditor({ ...addressEditor, postalCode: event.target.value.replace(/\D/g, "").slice(0, 6) })} /></label>
            </div>
            <label className="address-default"><input type="checkbox" checked={Boolean(addressEditor.isDefault)} onChange={(event) => setAddressEditor({ ...addressEditor, isDefault: event.target.checked })} /> Make this my default delivery address</label>
            <button className="button button--green" type="submit" disabled={saving}>{saving ? "Saving…" : "Save address"}</button>
          </form>}
          {!addresses.length && !addressEditor ? (!error && <p className="order-history__empty">No saved addresses yet. Add one before checkout.</p>) : <div className="address-grid">{addresses.map((address) => <article className="saved-address" key={address.id}>
            <div className="saved-address__top"><strong>{address.label}</strong>{address.isDefault && <span>Default</span>}</div>
            <b>{address.fullName}</b>
            <p>{[address.line1, address.line2, address.city, address.state, address.postalCode].filter(Boolean).join(", ")}</p>
            <div className="saved-address__actions">
              {returnToCheckout && <a className="address-add-prompt" href={`index.html?continue=checkout&address=${encodeURIComponent(address.id)}#menu`}>Use this address</a>}
              {!address.isDefault && <button type="button" onClick={() => void makeDefaultAddress(address)}>Make default</button>}
              <button type="button" onClick={() => { setError(""); setAddressEditor({ ...address }); }}>Edit</button>
              <button type="button" onClick={() => void deleteAddress(address)}>Delete</button>
            </div>
          </article>)}</div>}
        </div>}
      </section>
    </main>

    <footer className="site-footer account-page-footer"><Brand /><span>King Vadapav, delivered your way</span><a href="index.html#menu">See the menu ↑</a></footer>
    <div className={`toast${notice ? " is-visible" : ""}`} role="status" aria-live="polite">{notice}</div>
  </>;
}
