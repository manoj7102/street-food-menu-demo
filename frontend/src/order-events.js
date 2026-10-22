const ORDER_EVENT_TYPES = ["order.created", "order.status_updated", "order.cancelled"];
const SESSION_EVENT_TYPES = ["session.expired"];
const ORDER_POLL_INTERVAL_MS = 15_000;

export function createOrderPolling({
  onPoll,
  setIntervalImpl = globalThis.setInterval,
  clearIntervalImpl = globalThis.clearInterval,
} = {}) {
  if (typeof onPoll !== "function" || typeof setIntervalImpl !== "function" || typeof clearIntervalImpl !== "function") return () => {};
  let running = false;
  let stopped = false;
  const tick = async () => {
    if (running || stopped) return;
    running = true;
    try {
      await onPoll();
    } catch {
      // The next interval can recover after a transient refresh failure.
    } finally {
      running = false;
    }
  };
  const timer = setIntervalImpl(() => { void tick(); }, ORDER_POLL_INTERVAL_MS);
  return () => {
    stopped = true;
    clearIntervalImpl(timer);
  };
}

export function createOrderEventSubscription({ EventSourceImpl = globalThis.EventSource, onEvent, onSessionExpired, onConnectionChange = () => {} } = {}) {
  if (typeof EventSourceImpl !== "function") return () => {};
  const source = new EventSourceImpl("/api/events");
  let ended = false;
  source.onopen = () => onConnectionChange(true);
  source.onerror = () => { if (!ended) onConnectionChange(false); };
  for (const type of ORDER_EVENT_TYPES) {
    source.addEventListener(type, (message) => {
      try {
        const event = JSON.parse(message.data);
        if (event && typeof event === "object") onEvent?.(event);
      } catch {
        // Ignore a malformed event and let EventSource keep the connection alive.
      }
    });
  }
  for (const type of SESSION_EVENT_TYPES) {
    source.addEventListener(type, (message) => {
      try {
        const event = JSON.parse(message.data);
        if (!event || typeof event !== "object") return;
        ended = true;
        source.close();
        onConnectionChange(false);
        onSessionExpired?.(event);
      } catch {
        // Ignore a malformed event and let EventSource keep the connection alive.
      }
    });
  }
  return () => {
    ended = true;
    source.close();
  };
}

export function orderEventMessage(event, { isAdmin = false } = {}) {
  const order = event?.order || {};
  const number = order.orderNumber || "your order";
  if (event?.type === "order.created") {
    if (order.orderMode === "print") {
      return isAdmin ? `Saved print order ${number}.` : `Order ${number} was saved for printing.`;
    }
    return isAdmin ? `New order ${number} from ${order.customerName || "a customer"}.` : `Order ${number} was received.`;
  }
  if (event?.type === "order.cancelled") return `Order ${number} was cancelled.`;
  if (event?.type === "order.status_updated") return `Order ${number} is now ${order.status || "updated"}.`;
  return `Order ${number} was updated.`;
}

export function redirectAfterSessionExpired(destination, locationImpl = globalThis.location) {
  const next = destination === "admin" ? "admin" : "menu";
  locationImpl?.replace?.(`/login.html?next=${next}`);
}
