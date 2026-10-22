import assert from "node:assert/strict";
import { test } from "node:test";
import * as orderEvents from "../src/order-events.js";

const { createOrderEventSubscription, orderEventMessage, redirectAfterSessionExpired } = orderEvents;

class FakeEventSource {
  constructor(url) {
    this.url = url;
    this.listeners = new Map();
    this.closed = false;
    FakeEventSource.last = this;
  }

  addEventListener(type, listener) { this.listeners.set(type, listener); }
  emit(type, data) { this.listeners.get(type)?.({ data: JSON.stringify(data) }); }
  close() { this.closed = true; }
}

test("the browser event client subscribes to private order events and can disconnect", () => {
  const received = [];
  const disconnect = createOrderEventSubscription({ EventSourceImpl: FakeEventSource, onEvent: (event) => received.push(event) });
  assert.equal(FakeEventSource.last.url, "/api/events");

  FakeEventSource.last.emit("order.created", { type: "order.created", order: { orderNumber: "SF-100" } });
  FakeEventSource.last.emit("order.status_updated", { type: "order.status_updated", order: { orderNumber: "SF-100", status: "Preparing" } });
  assert.equal(received.length, 2);
  assert.equal(received[1].order.status, "Preparing");

  disconnect();
  assert.equal(FakeEventSource.last.closed, true);
});

test("order polling refreshes every 15 seconds, avoids overlap, and stops cleanly", async () => {
  let scheduled;
  let scheduledDelay;
  let cleared;
  let finishPoll;
  let polls = 0;
  const stop = orderEvents.createOrderPolling({
    onPoll: () => {
      polls += 1;
      return new Promise((resolve) => { finishPoll = resolve; });
    },
    setIntervalImpl: (callback, delay) => {
      scheduled = callback;
      scheduledDelay = delay;
      return 42;
    },
    clearIntervalImpl: (timer) => { cleared = timer; },
  });

  assert.equal(scheduledDelay, 15_000);
  scheduled();
  scheduled();
  await Promise.resolve();
  assert.equal(polls, 1);

  finishPoll();
  await Promise.resolve();
  await Promise.resolve();
  scheduled();
  await Promise.resolve();
  assert.equal(polls, 2);

  stop();
  assert.equal(cleared, 42);
  finishPoll();
  await Promise.resolve();
  scheduled();
  await Promise.resolve();
  assert.equal(polls, 2);
});

test("a session-expired event closes the stream and clears auth through its dedicated callback", () => {
  const orderEvents = [];
  const expiredEvents = [];
  const connectionStates = [];
  createOrderEventSubscription({
    EventSourceImpl: FakeEventSource,
    onEvent: (event) => orderEvents.push(event),
    onSessionExpired: (event) => expiredEvents.push(event),
    onConnectionChange: (connected) => connectionStates.push(connected),
  });

  FakeEventSource.last.emit("session.expired", { authenticated: false });

  assert.deepEqual(expiredEvents, [{ authenticated: false }]);
  assert.deepEqual(orderEvents, []);
  assert.deepEqual(connectionStates, [false]);
  assert.equal(FakeEventSource.last.closed, true);
});

test("an expired admin session redirects to the admin login flow", () => {
  const destinations = [];
  redirectAfterSessionExpired("admin", { replace: (url) => destinations.push(url) });
  assert.deepEqual(destinations, ["/login.html?next=admin"]);
});

test("order event messages are useful to customers and store staff", () => {
  const created = { type: "order.created", order: { orderNumber: "SF-100", customerName: "Manoj" } };
  const printCreated = { type: "order.created", order: { orderNumber: "SF-101", customerName: "Manoj", orderMode: "print" } };
  const updated = { type: "order.status_updated", order: { orderNumber: "SF-100", status: "Out for Delivery" } };
  assert.equal(orderEventMessage(created, { isAdmin: true }), "New order SF-100 from Manoj.");
  assert.equal(orderEventMessage(printCreated, { isAdmin: true }), "Saved print order SF-101.");
  assert.equal(orderEventMessage(printCreated), "Order SF-101 was saved for printing.");
  assert.equal(orderEventMessage(updated, { isAdmin: false }), "Order SF-100 is now Out for Delivery.");
});
