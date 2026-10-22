export class OrderEventBroker {
  constructor() {
    this.subscribers = new Set();
  }

  subscribe(identity, listener) {
    if (typeof listener !== "function") throw new TypeError("Order event listener must be a function.");
    const subscriber = {
      customerId: identity?.customerId || null,
      isAdmin: identity?.isAdmin === true,
      listener,
    };
    this.subscribers.add(subscriber);
    return () => this.subscribers.delete(subscriber);
  }

  publish(event) {
    if (!event || typeof event !== "object") return;
    for (const subscriber of this.subscribers) {
      if (!subscriber.isAdmin && subscriber.customerId !== event.customerId) continue;
      try {
        subscriber.listener(event);
      } catch {
        // A stale browser connection must not prevent delivery to other listeners.
      }
    }
  }
}
