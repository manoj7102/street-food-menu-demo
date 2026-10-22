import assert from "node:assert/strict";
import { test } from "node:test";
import { OrderEventBroker } from "../src/order-events.js";

test("order events reach the owning customer and administrators only", () => {
  const broker = new OrderEventBroker();
  const ownerEvents = [];
  const otherEvents = [];
  const adminEvents = [];

  const unsubscribeOwner = broker.subscribe({ customerId: "customer-1" }, (event) => ownerEvents.push(event));
  broker.subscribe({ customerId: "customer-2" }, (event) => otherEvents.push(event));
  broker.subscribe({ customerId: "admin", isAdmin: true }, (event) => adminEvents.push(event));

  const event = { type: "order.status_updated", customerId: "customer-1", order: { id: "order-1", status: "Preparing" } };
  broker.publish(event);

  assert.deepEqual(ownerEvents, [event]);
  assert.deepEqual(adminEvents, [event]);
  assert.deepEqual(otherEvents, []);

  unsubscribeOwner();
  broker.publish({ ...event, order: { id: "order-1", status: "Out for Delivery" } });
  assert.equal(ownerEvents.length, 1, "unsubscribed listeners must stop receiving events");
});

test("one broken event listener does not prevent other listeners from receiving an update", () => {
  const broker = new OrderEventBroker();
  const received = [];
  broker.subscribe({ isAdmin: true }, () => { throw new Error("closed connection"); });
  broker.subscribe({ isAdmin: true }, (event) => received.push(event));

  broker.publish({ type: "order.created", customerId: "customer-1", order: { id: "order-1" } });

  assert.equal(received.length, 1);
});
