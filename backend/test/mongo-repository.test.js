import assert from "node:assert/strict";
import { test } from "node:test";
import { Binary } from "mongodb";
import { MongoRepository } from "../src/mongo-repository.js";

class SettingsCollection {
  constructor(document) { this.document = document; }
  async findOne() { return this.document ? { ...this.document } : null; }
  async findOneAndUpdate(filter, update, options) {
    const current = this.document;
    const matches = (clause) => Object.entries(clause).every(([field, expected]) => {
      if (field === "$or") return expected.some(matches);
      if (expected && typeof expected === "object" && "$exists" in expected) return (field in (current || {})) === expected.$exists;
      return current?.[field] === expected;
    });
    if (current && !matches(filter)) {
      if (options.upsert) throw Object.assign(new Error("duplicate _id"), { code: 11000 });
      return { value: null };
    }
    if (!current && !options.upsert) return { value: null };
    this.document = { ...(current || { _id: filter._id }), ...update.$set };
    for (const [field, value] of Object.entries(update.$inc || {})) this.document[field] = (current?.[field] || 0) + value;
    return { ...this.document };
  }
}

for (const initial of [null, { _id: "default", isOpen: true }, { _id: "default", isOpen: true, revision: 4 }]) {
  test(`settings CAS allows one concurrent writer from ${initial ? `revision ${initial.revision ?? "missing"}` : "no document"}`, async () => {
    const collection = new SettingsCollection(initial);
    const repository = new MongoRepository({ collection: () => collection });
    const revision = initial?.revision || 0;
    if (initial) assert.equal((await repository.getRestaurantSettings()).revision, revision);
    const results = await Promise.all([
      repository.updateRestaurantSettings({ isOpen: false, updatedAt: 1000 }, revision),
      repository.updateRestaurantSettings({ isOpen: true, updatedAt: 2000 }, revision),
    ]);
    assert.equal(results.filter(Boolean).length, 1);
    assert.equal(results.filter(Boolean)[0].revision, revision + 1);
    assert.equal(collection.document.isOpen, false);
    assert.equal(collection.document.updatedAt.getTime(), 1000);
    assert.equal(await repository.updateRestaurantSettings({ deliveryFee: 90 }, revision), null);
    assert.equal(collection.document.deliveryFee, undefined);
  });
}

class AtomicCounterCollection {
  constructor() {
    this.documents = new Map();
  }

  async findOneAndUpdate(filter, update, options) {
    assert.deepEqual(options, { upsert: true, returnDocument: "after" });
    const existing = this.documents.get(filter._id);
    const document = existing || { _id: filter._id, ...update.$setOnInsert };
    document.count = (document.count || 0) + update.$inc.count;
    this.documents.set(filter._id, document);
    return { ...document };
  }
}

function repositoryWithRateLimits(rateLimits) {
  return new MongoRepository({
    collection(name) { return name === "otpRateLimits" ? rateLimits : {}; },
  });
}

test("index setup enforces uniqueness and expires temporary security records", async () => {
  const createdIndexes = [];
  const repository = new MongoRepository({
    collection(name) {
      return {
        async createIndex(keys, options) { createdIndexes.push({ collection: name, keys, options }); },
      };
    },
  });

  await repository.createIndexes();

  assert.equal(createdIndexes.some(({ keys }) => Object.keys(keys).length === 1 && keys._id === 1), false);
  assert.deepEqual(createdIndexes.find(({ collection, keys }) => collection === "customers" && keys.phone === 1)?.options, { unique: true });
  assert.deepEqual(createdIndexes.find(({ collection, keys }) => collection === "otpChallenges" && keys.phone === 1)?.options, { unique: true });
  assert.deepEqual(createdIndexes.find(({ collection, keys }) => collection === "otpRateLimits" && keys.expiresAt === 1)?.options, { expireAfterSeconds: 0 });
  assert.deepEqual(
    createdIndexes.find(({ collection, options }) => collection === "addresses" && options?.name === "one_default_address_per_customer"),
    {
      collection: "addresses",
      keys: { customerId: 1 },
      options: { unique: true, partialFilterExpression: { isDefault: true }, name: "one_default_address_per_customer" },
    },
  );
  assert.deepEqual(
    createdIndexes.find(({ collection, keys }) => collection === "orders" && keys.customerId === 1 && keys.idempotencyKey === 1)?.options,
    { unique: true, partialFilterExpression: { idempotencyKey: { $type: "string" } } },
  );
  assert.ok(createdIndexes.some(({ collection, keys }) => collection === "orders" && keys.status === 1 && keys.createdAt === -1));
  assert.ok(createdIndexes.some(({ collection, keys }) => collection === "orders" && keys.customerId === 1 && keys.status === 1 && keys.createdAt === -1));
});

test("ping checks the active MongoDB connection", async () => {
  let receivedCommand;
  const repository = new MongoRepository({
    collection() { return {}; },
    async command(command) {
      receivedCommand = command;
      return { ok: 1 };
    },
  });

  assert.equal(await repository.ping(), true);
  assert.deepEqual(receivedCommand, { ping: 1 });
});

test("OTP request rate limits are shared across instances and enforced separately by phone and IP", async () => {
  const rateLimits = new AtomicCounterCollection();
  const firstRepository = repositoryWithRateLimits(rateLimits);
  const secondRepository = repositoryWithRateLimits(rateLimits);
  const defaults = { now: 1_000, windowMs: 60_000, phoneLimit: 2, ipLimit: 2 };

  const firstTwoForPhone = await Promise.all([
    firstRepository.consumeOtpRequestRateLimit({ ...defaults, phone: "+919600000001", ip: "198.51.100.1" }),
    secondRepository.consumeOtpRequestRateLimit({ ...defaults, phone: "+919600000001", ip: "198.51.100.2" }),
  ]);
  assert.deepEqual(firstTwoForPhone.map(({ allowed }) => allowed), [true, true]);
  assert.deepEqual(
    await firstRepository.consumeOtpRequestRateLimit({ ...defaults, phone: "+919600000001", ip: "198.51.100.3" }),
    { allowed: false, phoneAllowed: false, ipAllowed: true },
  );

  await firstRepository.consumeOtpRequestRateLimit({ ...defaults, phone: "+919600000002", ip: "203.0.113.1" });
  await secondRepository.consumeOtpRequestRateLimit({ ...defaults, phone: "+919600000003", ip: "203.0.113.1" });
  assert.deepEqual(
    await firstRepository.consumeOtpRequestRateLimit({ ...defaults, phone: "+919600000004", ip: "203.0.113.1" }),
    { allowed: false, phoneAllowed: true, ipAllowed: false },
  );
});

test("OTP request rate limits open a fresh counter after the window ends", async () => {
  const rateLimits = new AtomicCounterCollection();
  const repository = repositoryWithRateLimits(rateLimits);
  const request = { phone: "+919600000001", ip: "198.51.100.1", windowMs: 60_000, phoneLimit: 1, ipLimit: 1 };

  assert.equal((await repository.consumeOtpRequestRateLimit({ ...request, now: 59_999 })).allowed, true);
  assert.equal((await repository.consumeOtpRequestRateLimit({ ...request, now: 59_999 })).allowed, false);
  assert.equal((await repository.consumeOtpRequestRateLimit({ ...request, now: 60_000 })).allowed, true);
  assert.deepEqual(
    [...rateLimits.documents.values()].map(({ expiresAt }) => expiresAt?.getTime()).sort((left, right) => left - right),
    [60_000, 60_000, 120_000, 120_000],
  );
});

test("OTP verification attempts are atomically reserved and conditionally consumed", async () => {
  const createdAt = new Date(1_000);
  const expiresAt = new Date(61_000);
  let challenge = {
    phone: "+919600000001",
    purpose: "customer",
    codeHash: "hash",
    attempts: 4,
    createdAt,
    expiresAt,
  };
  const challenges = {
    async findOneAndUpdate(filter, update, options) {
      assert.deepEqual(filter, {
        phone: "+919600000001",
        purpose: "customer",
        expiresAt: { $gt: new Date(2_000) },
        attempts: { $lt: 5 },
      });
      assert.deepEqual(update, { $inc: { attempts: 1 } });
      assert.deepEqual(options, { returnDocument: "after" });
      if (!challenge || challenge.attempts >= 5) return null;
      challenge = { ...challenge, attempts: challenge.attempts + 1 };
      return { ...challenge };
    },
    async deleteOne(filter) {
      assert.deepEqual(filter, {
        phone: "+919600000001",
        codeHash: "hash",
        purpose: "customer",
        createdAt,
        expiresAt: { $gt: new Date(2_000) },
        attempts: { $gte: 5, $lte: 5 },
      });
      if (!challenge || challenge.attempts < 5 || challenge.attempts > 5) return { deletedCount: 0 };
      challenge = null;
      return { deletedCount: 1 };
    },
  };
  const repository = new MongoRepository({ collection: () => challenges });

  const reservation = await repository.reserveOtpAttempt({
    phone: "+919600000001", purpose: "customer", now: 2_000, maxAttempts: 5,
  });
  assert.equal(reservation.attempts, 5);
  assert.equal(await repository.reserveOtpAttempt({
    phone: "+919600000001", purpose: "customer", now: 2_000, maxAttempts: 5,
  }), null);
  assert.equal(await repository.consumeOtpChallenge({
    phone: "+919600000001", codeHash: "hash", purpose: "customer", createdAt: 1_000,
    now: 2_000, reservedAttempt: 5, maxAttempts: 5,
  }), true);
});

test("failed OTP send cleanup deletes only the exact challenge it created", async () => {
  let receivedFilter;
  const challenges = {
    async deleteOne(filter) {
      receivedFilter = filter;
      return { deletedCount: 1 };
    },
  };
  const repository = new MongoRepository({ collection: () => challenges });

  assert.equal(await repository.deleteOtpChallenge({
    phone: "+919600000001",
    purpose: "customer",
    codeHash: "challenge-hash",
    createdAt: 1_000,
  }), true);
  assert.deepEqual(receivedFilter, {
    phone: "+919600000001",
    purpose: "customer",
    codeHash: "challenge-hash",
    createdAt: new Date(1_000),
  });
});

test("temporary OTP provider failures release only their exact reserved attempt", async () => {
  let receivedFilter;
  let receivedUpdate;
  const challenges = {
    async updateOne(filter, update) {
      receivedFilter = filter;
      receivedUpdate = update;
      return { modifiedCount: 1 };
    },
  };
  const repository = new MongoRepository({ collection: () => challenges });

  assert.equal(typeof repository.releaseOtpAttempt, "function");
  assert.equal(await repository.releaseOtpAttempt({
    phone: "+919600000001",
    purpose: "customer",
    codeHash: "challenge-hash",
    createdAt: 1_000,
    reservedAttempt: 1,
  }), true);
  assert.deepEqual(receivedFilter, {
    phone: "+919600000001",
    purpose: "customer",
    codeHash: "challenge-hash",
    createdAt: new Date(1_000),
    attempts: 1,
  });
  assert.deepEqual(receivedUpdate, { $inc: { attempts: -1 } });
});

test("menu seed upserts stable IDs and converts rupees to integer paise", async () => {
  let capturedOperations;
  const menu = {
    async bulkWrite(operations) { capturedOperations = operations; },
  };
  const repository = new MongoRepository({ collection: () => menu });
  const count = await repository.seedMenu([
    { id: "tea", name: "Tea", price: 15, image: "/assets/menu/tea.svg" },
    { id: "garlic-vadapav", name: "Garlic Vadapav", price: 35, image: "/assets/menu/garlic-vadapav.svg" },
  ]);

  assert.equal(count, 2);
  assert.equal(capturedOperations[0].updateOne.filter._id, "tea");
  assert.equal(capturedOperations[0].updateOne.update.$setOnInsert.pricePaise, 1500);
  assert.equal(capturedOperations[1].updateOne.filter._id, "garlic-vadapav");
  assert.equal(capturedOperations[1].updateOne.update.$setOnInsert.pricePaise, 3500);
  assert.equal(capturedOperations[1].updateOne.upsert, true);
  assert.equal(capturedOperations[1].updateOne.update.$setOnInsert.availableForOrder, true);
  assert.equal("$set" in capturedOperations[1].updateOne.update, false, "startup seeding must not overwrite admin price edits or availability");
  assert.equal(capturedOperations.length, 4);
  assert.deepEqual(capturedOperations[2], {
    updateOne: {
      filter: { _id: "tea", $or: [{ image: { $exists: false } }, { image: null }, { image: "" }] },
      update: { $set: { image: "/assets/menu/tea.svg" } },
    },
  });
});

test("menu image versions are stored by item and etag and read back as binary records", async () => {
  let replacement;
  const data = Buffer.from("uploaded-jpeg");
  const menuImages = {
    async replaceOne(filter, document, options) {
      replacement = { filter, document, options };
      return { acknowledged: true };
    },
    async findOne(filter) {
      assert.deepEqual(filter, { _id: `tea:${"a".repeat(64)}` });
      return {
        _id: `tea:${"a".repeat(64)}`,
        itemId: "tea",
        data: new Binary(data),
        contentType: "image/jpeg",
        etag: "a".repeat(64),
        size: data.length,
        updatedAt: new Date(1234),
      };
    },
  };
  const repository = new MongoRepository({
    collection(name) { return name === "menuImages" ? menuImages : {}; },
  });

  const saved = await repository.saveMenuImage("tea", {
    data,
    contentType: "image/jpeg",
    etag: "a".repeat(64),
    size: data.length,
    updatedAt: 1234,
  });
  assert.deepEqual(replacement, {
    filter: { _id: `tea:${"a".repeat(64)}` },
    document: {
      _id: `tea:${"a".repeat(64)}`,
      itemId: "tea",
      data,
      contentType: "image/jpeg",
      etag: "a".repeat(64),
      size: data.length,
      updatedAt: new Date(1234),
    },
    options: { upsert: true },
  });
  assert.equal(saved.id, "tea");
  assert.equal(saved.updatedAt, 1234);

  const found = await repository.getMenuImage("tea", "a".repeat(64));
  assert.equal(found.id, "tea");
  assert.deepEqual(found.data, data);
  assert.equal(found.updatedAt, 1234);
});

test("a pending menu item is activated only while it is still an inactive image draft", async () => {
  let received;
  const menuItems = {
    async findOneAndUpdate(filter, update, options) {
      received = { filter, update, options };
      return { value: { _id: "tea", ...update.$set } };
    },
  };
  const repository = new MongoRepository({
    collection(name) { return name === "menuItems" ? menuItems : {}; },
  });
  const updated = await repository.activatePendingMenuItemWithImage("tea", {
    image: "/api/menu-images/tea?v=abc",
    active: true,
    availableForOrder: true,
    pendingImage: false,
    updatedAt: 1234,
  });

  assert.deepEqual(received, {
    filter: { _id: "tea", pendingImage: true, active: false },
    update: { $set: {
      image: "/api/menu-images/tea?v=abc",
      active: true,
      availableForOrder: true,
      pendingImage: false,
      updatedAt: new Date(1234),
    } },
    options: { returnDocument: "after" },
  });
  assert.equal(updated.id, "tea");
  assert.equal(updated.pendingImage, false);
});

test("order status updates use an expected previous status to prevent skips", async () => {
  let savedOrder = { _id: "order-1", status: "Order Received", createdAt: new Date(1), updatedAt: new Date(1) };
  let capturedFilter;
  const orders = {
    async findOneAndUpdate(filter, update) {
      capturedFilter = filter;
      if (filter._id !== savedOrder._id || filter.status !== savedOrder.status) return null;
      savedOrder = { ...savedOrder, ...update.$set };
      return { value: savedOrder };
    },
  };
  const repository = new MongoRepository({ collection: () => orders });
  const skipped = await repository.updateOrderStatus("order-1", "Preparing", "Out for Delivery", 2);
  assert.equal(skipped, null);

  const updated = await repository.updateOrderStatus("order-1", "Order Received", "Preparing", 3);
  assert.equal(updated.id, "order-1");
  assert.equal(updated.status, "Preparing");
  assert.equal(updated.updatedAt, 3);
  assert.deepEqual(capturedFilter, { _id: "order-1", status: "Order Received", orderMode: { $ne: "print" } });
});

test("idempotent order creation returns the winner after a concurrent duplicate-key race", async () => {
  const existing = {
    _id: "existing-order",
    customerId: "customer-1",
    idempotencyKey: "checkout-key",
    idempotencyFingerprint: "original-fingerprint",
    createdAt: new Date(1),
    updatedAt: new Date(1),
  };
  let lookupFilter;
  let customerUpdated = false;
  const duplicate = Object.assign(new Error("duplicate key"), { code: 11000 });
  const orders = {
    async insertOne() { throw duplicate; },
    async findOne(filter) { lookupFilter = filter; return existing; },
  };
  const customers = {
    async updateOne() { customerUpdated = true; },
  };
  const repository = new MongoRepository({
    collection(name) { return name === "orders" ? orders : name === "customers" ? customers : {}; },
  });

  const result = await repository.createOrderIdempotent({
    id: "losing-order",
    customerId: "customer-1",
    phone: "+919600000001",
    customerName: "Manoj",
    idempotencyKey: "checkout-key",
    idempotencyFingerprint: "new-fingerprint",
    createdAt: 2,
    updatedAt: 2,
  });

  assert.deepEqual(lookupFilter, { customerId: "customer-1", idempotencyKey: "checkout-key" });
  assert.equal(result.created, false);
  assert.equal(result.order.id, "existing-order");
  assert.equal(result.fingerprint, "original-fingerprint");
  assert.equal("idempotencyKey" in result.order, false);
  assert.equal("idempotencyFingerprint" in result.order, false);
  assert.equal(customerUpdated, false, "a losing retry must not overwrite the customer name");
});

test("an order without a customer name does not erase the customer's saved name", async () => {
  let updates = 0;
  const customers = {
    async updateOne() { updates += 1; },
  };
  const repository = new MongoRepository({
    collection(name) { return name === "customers" ? customers : {}; },
  });

  await repository.updateCustomerName("+919600000001", "");
  assert.equal(updates, 0);
});

test("order lists keep every active order ahead of bounded terminal history", async () => {
  const calls = [];
  const active = [
    { _id: "old-active", status: "Preparing", createdAt: new Date(1), updatedAt: new Date(1) },
    { _id: "new-active", status: "Order Received", createdAt: new Date(2), updatedAt: new Date(2) },
  ];
  const terminal = [
    { _id: "recent-terminal", status: "Delivered", createdAt: new Date(3), updatedAt: new Date(3) },
    { _id: "print-order", orderMode: "print", status: "Order Received", createdAt: new Date(4), updatedAt: new Date(4) },
  ];
  const orders = {
    find(filter) {
      const isActive = Boolean(filter.status?.$in);
      const call = { filter, sort: null, limit: null };
      calls.push(call);
      return {
        sort(value) {
          call.sort = value;
          return {
            ...(isActive
              ? { async toArray() { return active; } }
              : {
                limit(valueToSet) {
                  call.limit = valueToSet;
                  return { async toArray() { return terminal; } };
                },
              }),
          };
        },
      };
    },
  };
  const repository = new MongoRepository({ collection: () => orders });

  const adminOrders = await repository.listAllOrders();
  assert.deepEqual(adminOrders.map(({ id }) => id), ["new-active", "old-active", "print-order", "recent-terminal"]);
  assert.deepEqual(calls[0].filter, { orderMode: { $ne: "print" }, status: { $in: ["Order Received", "Preparing", "Out for Delivery"] } });
  assert.deepEqual(calls[1].filter, { $or: [{ orderMode: "print" }, { status: { $nin: ["Order Received", "Preparing", "Out for Delivery"] } }] });
  assert.equal(calls[1].limit, 500);

  calls.length = 0;
  const customerOrders = await repository.listOrdersByCustomer("customer-1");
  assert.deepEqual(customerOrders.map(({ id }) => id), ["new-active", "old-active", "print-order", "recent-terminal"]);
  assert.deepEqual(calls[0].filter, { customerId: "customer-1", orderMode: { $ne: "print" }, status: { $in: ["Order Received", "Preparing", "Out for Delivery"] } });
  assert.deepEqual(calls[1].filter, { customerId: "customer-1", $or: [{ orderMode: "print" }, { status: { $nin: ["Order Received", "Preparing", "Out for Delivery"] } }] });
  assert.equal(calls[1].limit, 100);
});

test("customer cancellation is an atomic status update that keeps the order record", async () => {
  let savedOrder = { _id: "order-1", customerId: "customer-1", status: "Order Received" };
  let capturedFilter;
  let capturedUpdate;
  const orders = {
    async updateOne(filter, update) {
      capturedFilter = filter;
      capturedUpdate = update;
      if (filter._id !== savedOrder._id || filter.customerId !== savedOrder.customerId || filter.status !== savedOrder.status) return { modifiedCount: 0 };
      savedOrder = { ...savedOrder, ...update.$set };
      return { modifiedCount: 1 };
    },
  };
  const repository = new MongoRepository({ collection: () => orders });
  const cancelled = await repository.cancelOrder("order-1", "customer-1", "Order Received", 1000);
  assert.equal(cancelled, true);
  assert.deepEqual(capturedFilter, { _id: "order-1", customerId: "customer-1", status: "Order Received", orderMode: { $ne: "print" } });
  assert.equal(savedOrder.status, "Cancelled");
  assert.equal(savedOrder.cancelledAt.getTime(), 1000);
  assert.equal(savedOrder.updatedAt.getTime(), 1000);
});

test("admin cancellation atomically accepts active statuses and returns the cancelled order", async () => {
  let capturedFilter;
  const orders = {
    async findOneAndUpdate(filter, update) {
      capturedFilter = filter;
      return { value: { _id: "order-1", status: update.$set.status, createdAt: new Date(1), updatedAt: update.$set.updatedAt, cancelledAt: update.$set.cancelledAt } };
    },
  };
  const repository = new MongoRepository({ collection: () => orders });
  const cancelled = await repository.cancelOrderByAdmin("order-1", 2000);
  assert.deepEqual(capturedFilter, { _id: "order-1", status: { $in: ["Order Received", "Preparing", "Out for Delivery"] }, orderMode: { $ne: "print" } });
  assert.equal(cancelled.id, "order-1");
  assert.equal(cancelled.status, "Cancelled");
  assert.equal(cancelled.cancelledAt.getTime(), 2000);
});

test("saved addresses are persisted with customer ownership and default-address updates", async () => {
  let savedAddress;
  let clearedDefaults = false;
  let ownerQuery;
  const addresses = {
    async updateMany(filter, update) {
      assert.deepEqual(filter, { customerId: "customer-1", _id: { $ne: "address-1" }, isDefault: true });
      assert.deepEqual(update, { $set: { isDefault: false } });
      clearedDefaults = true;
    },
    async insertOne(document) { savedAddress = document; },
    async findOneAndUpdate(filter, update) {
      assert.deepEqual(filter, { _id: "address-1", customerId: "customer-1" });
      savedAddress = { ...savedAddress, ...update.$set };
      return savedAddress;
    },
    async findOne(filter) {
      ownerQuery = filter;
      if (filter._id && filter._id !== savedAddress._id) return null;
      return filter.customerId === savedAddress.customerId ? savedAddress : null;
    },
  };
  const repository = new MongoRepository({ collection: () => addresses });
  const created = await repository.createAddress({ id: "address-1", customerId: "customer-1", label: "Home", isDefault: true, createdAt: 1, updatedAt: 1 });
  assert.equal(clearedDefaults, true);
  assert.equal(created.id, "address-1");
  assert.equal(savedAddress._id, "address-1");
  const found = await repository.findAddressByCustomer("address-1", "customer-1");
  assert.equal(found.id, "address-1");
  assert.deepEqual(ownerQuery, { _id: "address-1", customerId: "customer-1" });
  assert.equal(await repository.findAddressByCustomer("address-1", "customer-2"), null);
});
