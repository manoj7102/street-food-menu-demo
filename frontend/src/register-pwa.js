export async function registerPwa({ navigatorObject = globalThis.navigator } = {}) {
  if (!navigatorObject?.serviceWorker) return false;
  try {
    await navigatorObject.serviceWorker.register("/service-worker.js", { scope: "/", type: "module" });
    return true;
  } catch {
    return false;
  }
}
