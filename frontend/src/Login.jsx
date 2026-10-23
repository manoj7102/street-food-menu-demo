import { useEffect, useState } from "react";
import { buildAuthPayload, shouldContinueAuthenticatedSession } from "./login-auth.js";

async function readJson(response) {
  try { return await response.json(); } catch { return {}; }
}

export default function Login() {
  const requestedNext = new URLSearchParams(window.location.search).get("next");
  const nextStep = requestedNext === "checkout" || requestedNext === "admin" || requestedNext === "addresses" ? requestedNext : "menu";
  const [phone, setPhone] = useState("");
  const [requestedPhone, setRequestedPhone] = useState("");
  const [code, setCode] = useState("");
  const [testCode, setTestCode] = useState("");
  const [status, setStatus] = useState("Enter your mobile number to receive a secure verification code.");
  const [error, setError] = useState("");
  const [codeRequested, setCodeRequested] = useState(false);
  const [busy, setBusy] = useState(false);
  const [resendAfter, setResendAfter] = useState(0);
  const [clock, setClock] = useState(Date.now);
  const cooldownSeconds = Math.max(0, Math.ceil((resendAfter - clock) / 1000));

  useEffect(() => {
    if (!resendAfter) return undefined;
    const timer = window.setInterval(() => setClock(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [resendAfter]);

  useEffect(() => {
    document.body.classList.add("login-page");
    return () => document.body.classList.remove("login-page");
  }, []);

  useEffect(() => {
    let active = true;
    fetch("/api/session", { credentials: "same-origin", cache: "no-store" })
      .then(async (response) => response.ok ? readJson(response) : {})
      .then((result) => {
        if (!active || !result.authenticated) return;
        if (shouldContinueAuthenticatedSession(nextStep, result)) continueAfterLogin(nextStep);
        else setStatus("This signed-in account is not authorized for administrator access. Sign in with the administrator number.");
      })
      .catch(() => { /* Keep the sign-in form available if the API is offline. */ });
    return () => { active = false; };
  }, [nextStep]);

  const requestCode = async (event) => {
    event?.preventDefault();
    if (busy || Date.now() < resendAfter) return;
    setError("");
    if (!/^[6-9]\d{9}$/.test(phone)) {
      setError("Enter a valid 10-digit Indian mobile number.");
      return;
    }
    setBusy(true);
    setStatus("Requesting a verification code…");
    try {
      const response = await fetch("/api/auth/otp", {
        method: "POST", credentials: "same-origin",
        headers: { "Content-Type": "application/json" }, body: JSON.stringify(buildAuthPayload(nextStep, { phone })),
      });
      const result = await readJson(response);
      if (response.ok || response.status === 429) {
        const retryHeader = response.headers?.get("Retry-After");
        const headerSeconds = /^\d+$/.test(retryHeader || "") ? Number(retryHeader) : Math.ceil((Date.parse(retryHeader) - Date.now()) / 1000);
        const waitSeconds = Math.max(response.status === 429 ? 900 : 60, Number(result.retryAfterSeconds) || 0, Number.isFinite(headerSeconds) ? headerSeconds : 0);
        setClock(Date.now());
        setResendAfter(Date.now() + waitSeconds * 1000);
      }
      if (!response.ok) throw new Error(result.error || "A verification code could not be sent.");
      setRequestedPhone(phone);
      setCodeRequested(true);
      setTestCode(result.testCode || "");
      setCode("");
      setStatus(result.testCode ? "This code is for local testing only. No SMS was sent." : "Code sent. It expires in 10 minutes.");
    } catch (requestError) {
      setStatus(requestError.message || "Phone verification is unavailable. Please try again later.");
    } finally {
      setBusy(false);
    }
  };

  const verifyCode = async (event) => {
    event.preventDefault();
    setError("");
    if (!/^\d{6}$/.test(code)) {
      setError("Enter the 6-digit verification code.");
      return;
    }
    setBusy(true);
    setStatus("Checking the code…");
    try {
      const response = await fetch("/api/auth/verify", {
        method: "POST", credentials: "same-origin",
        headers: { "Content-Type": "application/json" }, body: JSON.stringify(buildAuthPayload(nextStep, { phone: requestedPhone, code })),
      });
      const result = await readJson(response);
      if (!response.ok) throw new Error(result.error || "That code could not be verified.");
      setStatus("Signed in. Returning you to the menu…");
      continueAfterLogin(nextStep);
    } catch (verifyError) {
      setStatus(verifyError.message || "The code could not be verified. Please try again.");
    } finally {
      setBusy(false);
    }
  };

  const changeNumber = () => {
    setCodeRequested(false);
    setCode("");
    setRequestedPhone("");
    setTestCode("");
    setError("");
    setStatus("Enter your mobile number to request a new code.");
  };

  return <>
    <div className="announcement"><span className="announcement__dot" /> YOUR ORDER, YOUR ACCOUNT</div>
    <header className="site-header login-header">
      <a className="brand" href="index.html#top" aria-label="King Vadapav home"><img className="brand__logo" src="/assets/brand/king-vadapav-256.png" alt="" /><span className="brand__name">King<br /><b>Vadapav</b></span></a>
      <a className="header-auth" href="index.html#menu">Back to menu</a>
    </header>
    <main className="login-main">
      <section className="login-card" aria-labelledby="login-title">
        <p className="eyebrow eyebrow--dark"><span>PHONE VERIFICATION</span></p>
        <h1 id="login-title">Welcome <em>back.</em></h1>
        <p className="login-copy">Sign in with your Indian mobile number to continue to checkout and keep your orders together.</p>
        {!codeRequested ? <form noValidate onSubmit={requestCode}>
          <label htmlFor="phone-number">Mobile number</label>
          <div className="login-phone-input"><span>+91</span><input id="phone-number" type="tel" inputMode="numeric" autoComplete="tel-national" maxLength="10" placeholder="10-digit mobile number" required value={phone} aria-invalid={Boolean(error)} onChange={(event) => { setPhone(event.target.value.replace(/\D/g, "").slice(0, 10)); setError(""); }} /></div>
          {error && <small className="field-error" aria-live="polite">{error}</small>}
          <button className="button button--green login-submit" type="submit" disabled={busy || cooldownSeconds > 0}>{busy ? "Sending…" : cooldownSeconds > 0 ? `Try again in ${cooldownSeconds}s` : "Send verification code"} <span>→</span></button>
        </form> : <form noValidate onSubmit={verifyCode}>
          <p className="login-copy">Enter the 6-digit code for <strong>+91 {requestedPhone}</strong>.</p>
          <label htmlFor="verification-code">Verification code</label>
          <input className="login-code-input" id="verification-code" type="text" inputMode="numeric" autoComplete="one-time-code" maxLength="6" pattern="[0-9]{6}" placeholder="6-digit code" required value={code} aria-invalid={Boolean(error)} onChange={(event) => setCode(event.target.value.replace(/\D/g, "").slice(0, 6))} />
          {testCode && <div className="local-code">Local test code: {testCode}</div>}
          {error && <small className="field-error" aria-live="polite">{error}</small>}
          <button className="button button--green login-submit" type="submit" disabled={busy}>{busy ? "Verifying…" : "Verify and continue"} <span>→</span></button>
          <button className="login-back" type="button" disabled={busy || cooldownSeconds > 0} aria-describedby="otp-resend-status" onClick={() => void requestCode()}>Resend verification code</button>
          <p id="otp-resend-status" role="status" aria-live="polite">{cooldownSeconds > 0 ? `You can request another code in ${cooldownSeconds} seconds.` : "You can request another verification code now."}</p>
          <button className="login-back" type="button" onClick={changeNumber}>Use a different number</button>
        </form>}
        <p className={`login-status${error || status.includes("unavailable") || status.includes("could not") || status.includes("not authorized") ? " is-error" : ""}`} role="status" aria-live="polite">{status}</p>
        <a className="login-back-link" href="index.html#menu">Return to the menu</a>
      </section>
    </main>
  </>;
}

function continueAfterLogin(nextStep) {
  if (nextStep === "checkout") window.location.replace("index.html?continue=checkout#menu");
  else if (nextStep === "admin") window.location.replace("/admin");
  else if (nextStep === "addresses") {
    const params = new URLSearchParams(window.location.search);
    const addressParams = new URLSearchParams();
    if (params.get("return") === "checkout") addressParams.set("return", "checkout");
    if (params.get("add") === "1") addressParams.set("add", "1");
    const query = addressParams.toString();
    window.location.replace(`addresses.html${query ? `?${query}` : ""}`);
  }
  else window.location.replace("index.html#menu");
}
