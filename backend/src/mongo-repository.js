import { MongoClient } from "mongodb";

const ACTIVE_ORDER_STATUSES = ["Order Received", "Preparing", "Out for Delivery"];
const DEFAULT_ADDRESS_RETRIES = 5;

function returnedDocument(result) {
  return result?.value !== undefined ? result.value : result;
}

function publicAddress(document) {
  if (!document) return null;
  const { _id, ...item } = document;
  return { ...item, id: item.id || _id };
}

function menuImageRecord(document) {
  if (!document) return null;
  const { _id, itemId, data, updatedAt, ...metadata } = document;
  const bytes = Buffer.isBuffer(data)
    ? data
    : Buffer.from(typeof data?.value === "function" ? data.value() : data);
  return {
    id: String(itemId || _id),
    ...metadata,
    data: bytes,
    updatedAt: updatedAt instanceof Date ? updatedAt.getTime() : updatedAt,
  };
}

function isDuplicateKey(error) {
  return error?.code === 11000;
}

function menuDocument(item, sortOrder) {
  const { price, ...rest } = item;
  return {
    ...rest,
    pricePaise: Math.round(price * 100),
    sortOrder,
    active: true,
    availableForOrder: true,
    updatedAt: new Date(),
  };
}

function publicOrder(document) {
  if (!document) return null;
  const { _id, createdAt, updatedAt, idempotencyKey, idempotencyFingerprint, ...rest } = document;
  return {
    id: _id,
    ...rest,
    createdAt: createdAt instanceof Date ? createdAt.getTime() : createdAt,
    updatedAt: updatedAt instanceof Date ? updatedAt.getTime() : updatedAt,
  };
}

function newestFirst(left, right) {
  return Number(right.createdAt || 0) - Number(left.createdAt || 0);
}

export class MongoRepository {
  constructor(database) {
    this.database = database;
    this.menu = database.collection("menuItems");
    this.menuImages = database.collection("menuImages");
    this.customers = database.collection("customers");
    this.otpChallenges = database.collection("otpChallenges");
    this.otpRateLimits = database.collection("otpRateLimits");
    this.sessions = database.collection("sessions");
    this.orders = database.collection("orders");
    this.addresses = database.collection("addresses");
    this.settings = database.collection("restaurantSettings");
    this.audit = database.collection("auditLog");
  }

  static async connect({ uri, databaseName }) {
    if (!uri) throw new Error("MONGODB_URI is required before the API can start.");
    const client = new MongoClient(uri, {
      appName: "street-food-menu",
      maxPoolSize: 5,
      serverSelectionTimeoutMS: 10000,
    });
    await client.connect();
    const repository = new MongoRepository(client.db(databaseName || "street-food-menu-app"));
    repository.client = client;
    await repository.createIndexes();
    return repository;
  }

  async close() {
    await this.client?.close();
  }

  async ping() {
    await this.database.command({ ping: 1 });
    return true;
  }

  async createIndexes() {
    await Promise.all([
      this.customers.createIndex({ phone: 1 }, { unique: true }),
      this.otpChallenges.createIndex({ phone: 1 }, { unique: true }),
      this.otpChallenges.createIndex({ expiresAt: 1 }, { expireAfterSeconds: 0 }),
      this.otpRateLimits.createIndex({ expiresAt: 1 }, { expireAfterSeconds: 0 }),
      this.sessions.createIndex({ expiresAt: 1 }, { expireAfterSeconds: 0 }),
      this.sessions.createIndex({ tokenHash: 1 }, { unique: true }),
      this.sessions.createIndex({ customerId: 1 }),
      this.orders.createIndex({ orderNumber: 1 }, { unique: true }),
      this.orders.createIndex({ customerId: 1, createdAt: -1 }),
      this.orders.createIndex({ status: 1, createdAt: -1 }),
      this.orders.createIndex({ customerId: 1, status: 1, createdAt: -1 }),
      this.orders.createIndex(
        { customerId: 1, idempotencyKey: 1 },
        { unique: true, partialFilterExpression: { idempotencyKey: { $type: "string" } } },
      ),
      this.addresses.createIndex({ customerId: 1, createdAt: -1 }),
      this.addresses.createIndex(
        { customerId: 1 },
        { unique: true, partialFilterExpression: { isDefault: true }, name: "one_default_address_per_customer" },
      ),
      this.menuImages.createIndex({ itemId: 1, updatedAt: -1 }),
      this.audit.createIndex({ createdAt: -1 }),
      this.audit.createIndex({ actorId: 1, createdAt: -1 }),
    ]);
  }

  async seedMenu(items) {
    const insertOperations = items.map((item, sortOrder) => ({
      updateOne: {
        filter: { _id: item.id },
        update: { $setOnInsert: { ...menuDocument(item, sortOrder), createdAt: new Date() } },
        upsert: true,
      },
    }));
    const imageBackfills = items.filter((item) => typeof item.image === "string" && item.image).map((item) => ({
      updateOne: {
        filter: { _id: item.id, $or: [{ image: { $exists: false } }, { image: null }, { image: "" }] },
        update: { $set: { image: item.image } },
      },
    }));
    const operations = [...insertOperations, ...imageBackfills];
    if (operations.length) await this.menu.bulkWrite(operations, { ordered: true });
    return items.length;
  }

  async listMenuItems() {
    return this.menu.find({ active: true }, { projection: { _id: 0 } }).sort({ sortOrder: 1 }).toArray();
  }

  async findMenuItems(ids) {
    return this.menu.find({ _id: { $in: ids }, active: true }).toArray().then((items) => items.map(({ _id, ...item }) => ({ id: _id, ...item })));
  }

  async listAllMenuItems() {
    const items = await this.menu.find({}).sort({ sortOrder: 1, createdAt: 1 }).toArray();
    return items.map(({ _id, ...item }) => ({ id: _id, ...item }));
  }

  async createMenuItem(item) {
    const document = { ...item, _id: item.id, pricePaise: item.pricePaise, createdAt: new Date(item.createdAt), updatedAt: new Date(item.updatedAt) };
    await this.menu.insertOne(document);
    const { _id, ...saved } = document;
    return { id: _id, ...saved };
  }

  async updateMenuItem(id, updates) {
    const changes = { ...updates };
    if ("updatedAt" in changes) changes.updatedAt = new Date(changes.updatedAt);
    const result = await this.menu.findOneAndUpdate({ _id: id }, { $set: changes }, { returnDocument: "after" });
    const document = result?.value || result;
    if (!document) return null;
    const { _id, ...item } = document;
    return { id: _id, ...item };
  }

  async activatePendingMenuItemWithImage(id, updates) {
    const changes = { ...updates };
    if ("updatedAt" in changes) changes.updatedAt = new Date(changes.updatedAt);
    const result = await this.menu.findOneAndUpdate(
      { _id: id, pendingImage: true, active: false },
      { $set: changes },
      { returnDocument: "after" },
    );
    const document = returnedDocument(result);
    if (!document) return null;
    const { _id, ...item } = document;
    return { id: _id, ...item };
  }

  async archiveMenuItem(id) {
    return this.updateMenuItem(id, { active: false, updatedAt: Date.now() });
  }

  async saveMenuImage(id, image) {
    const recordId = `${id}:${image.etag}`;
    const document = {
      _id: recordId,
      itemId: id,
      ...image,
      data: Buffer.from(image.data),
      updatedAt: new Date(image.updatedAt),
    };
    await this.menuImages.replaceOne({ _id: recordId }, document, { upsert: true });
    return menuImageRecord(document);
  }

  async getMenuImage(id, etag = null) {
    const document = etag
      ? await this.menuImages.findOne({ _id: `${id}:${etag}` })
      : await this.menuImages.findOne({ itemId: id }, { sort: { updatedAt: -1 } });
    return menuImageRecord(document);
  }

  async listAddresses(customerId) {
    return this.addresses.find({ customerId }).sort({ isDefault: -1, createdAt: -1 }).toArray().then((items) => items.map(({ _id, ...item }) => ({ ...item, id: item.id || _id })));
  }

  async findAddressByCustomer(id, customerId) {
    const document = await this.addresses.findOne({ _id: id, customerId });
    return publicAddress(document);
  }

  async promoteDefaultAddress(id, customerId) {
    for (let attempt = 0; attempt < DEFAULT_ADDRESS_RETRIES; attempt += 1) {
      await this.addresses.updateMany(
        { customerId, _id: { $ne: id }, isDefault: true },
        { $set: { isDefault: false } },
      );
      try {
        const result = await this.addresses.findOneAndUpdate(
          { _id: id, customerId },
          { $set: { isDefault: true } },
          { returnDocument: "after" },
        );
        return publicAddress(returnedDocument(result));
      } catch (error) {
        if (!isDuplicateKey(error)) throw error;
      }
    }
    return this.findAddressByCustomer(id, customerId);
  }

  async ensureDefaultAddress(customerId, excludedId = null) {
    for (let attempt = 0; attempt < DEFAULT_ADDRESS_RETRIES; attempt += 1) {
      const current = await this.addresses.findOne({ customerId, isDefault: true });
      if (current) return publicAddress(current);

      const candidateFilter = { customerId, ...(excludedId ? { _id: { $ne: excludedId } } : {}) };
      let candidate = await this.addresses.findOne(candidateFilter, { sort: { createdAt: 1, _id: 1 } });
      if (!candidate && excludedId) {
        candidate = await this.addresses.findOne({ customerId }, { sort: { createdAt: 1, _id: 1 } });
      }
      if (!candidate) return null;

      try {
        const result = await this.addresses.findOneAndUpdate(
          { _id: candidate._id, customerId },
          { $set: { isDefault: true } },
          { returnDocument: "after" },
        );
        const promoted = returnedDocument(result);
        if (promoted) return publicAddress(promoted);
      } catch (error) {
        if (!isDuplicateKey(error)) throw error;
      }
    }
    return publicAddress(await this.addresses.findOne({ customerId, isDefault: true }));
  }

  async createAddress(address) {
    const requestedDefault = address.isDefault === true;
    const document = {
      ...address,
      _id: address.id,
      isDefault: false,
      createdAt: new Date(address.createdAt),
      updatedAt: new Date(address.updatedAt),
    };
    await this.addresses.insertOne(document);
    if (requestedDefault) await this.promoteDefaultAddress(address.id, address.customerId);
    else await this.ensureDefaultAddress(address.customerId);
    return this.findAddressByCustomer(address.id, address.customerId);
  }

  async updateAddress(id, customerId, updates) {
    const changes = { ...updates };
    const requestedDefault = changes.isDefault;
    if (requestedDefault === true) delete changes.isDefault;
    if (changes.updatedAt) changes.updatedAt = new Date(changes.updatedAt);
    let document;
    if (Object.keys(changes).length) {
      const result = await this.addresses.findOneAndUpdate(
        { _id: id, customerId },
        { $set: changes },
        { returnDocument: "after" },
      );
      document = returnedDocument(result);
    } else {
      document = await this.addresses.findOne({ _id: id, customerId });
    }
    if (!document) return null;

    if (requestedDefault === true) await this.promoteDefaultAddress(id, customerId);
    else await this.ensureDefaultAddress(customerId, requestedDefault === false ? id : null);
    return this.findAddressByCustomer(id, customerId);
  }

  async deleteAddress(id, customerId) {
    const result = await this.addresses.findOneAndDelete({ _id: id, customerId });
    const deleted = returnedDocument(result);
    if (!deleted) return false;
    if (deleted.isDefault === true) await this.ensureDefaultAddress(customerId);
    return true;
  }

  async getRestaurantSettings() {
    const document = await this.settings.findOne({ _id: "default" });
    if (!document) return null;
    const { _id, ...settings } = document;
    return { revision: 0, ...settings };
  }

  async updateRestaurantSettings(settings, expectedRevision) {
    const { revision, ...changes } = settings;
    const filter = expectedRevision === 0
      ? { _id: "default", $or: [{ revision: 0 }, { revision: { $exists: false } }] }
      : { _id: "default", revision: expectedRevision };
    let result;
    try {
      result = await this.settings.findOneAndUpdate(
        filter,
        { $set: { ...changes, updatedAt: settings.updatedAt !== undefined ? new Date(settings.updatedAt) : new Date() }, $inc: { revision: 1 } },
        { upsert: expectedRevision === 0, returnDocument: "after" },
      );
    } catch (error) {
      if (isDuplicateKey(error)) return null;
      throw error;
    }
    const document = returnedDocument(result);
    if (!document) return null;
    const { _id, updatedAt, ...saved } = document;
    return { ...saved, ...(updatedAt ? { updatedAt: updatedAt.getTime() } : {}) };
  }

  async listAllOrders() {
    return this.listOrdersWithActiveFirst({}, 500);
  }

  async recordAudit(entry) {
    const document = { ...entry, createdAt: new Date(entry.createdAt) };
    await this.audit.insertOne(document);
  }

  async consumeOtpRequestRateLimit({ phone, ip, now, windowMs, phoneLimit, ipLimit }) {
    const window = Math.floor(now / windowMs);
    const expiresAt = new Date((window + 1) * windowMs);
    const increment = async (scope, value, limit) => {
      const result = await this.otpRateLimits.findOneAndUpdate(
        { _id: `${scope}:${value}:${window}` },
        { $inc: { count: 1 }, $setOnInsert: { expiresAt } },
        { upsert: true, returnDocument: "after" },
      );
      const document = result?.value || result;
      return document.count <= limit;
    };
    const [phoneAllowed, ipAllowed] = await Promise.all([
      increment("phone", phone, phoneLimit),
      increment("ip", ip, ipLimit),
    ]);
    return { allowed: phoneAllowed && ipAllowed, phoneAllowed, ipAllowed };
  }

  async createOtpChallenge(challenge) {
    await this.otpChallenges.updateOne(
      { phone: challenge.phone },
      {
        $set: {
          codeHash: challenge.codeHash,
          purpose: challenge.purpose,
          attempts: challenge.attempts,
          createdAt: new Date(challenge.createdAt),
          expiresAt: new Date(challenge.expiresAt),
        },
      },
      { upsert: true },
    );
  }

  async deleteOtpChallenge({ phone, purpose, codeHash, createdAt }) {
    const result = await this.otpChallenges.deleteOne({
      phone,
      purpose,
      codeHash,
      createdAt: new Date(createdAt),
    });
    return result.deletedCount === 1;
  }

  async getOtpChallenge(phone) {
    const challenge = await this.otpChallenges.findOne({ phone });
    if (!challenge) return null;
    return { ...challenge, createdAt: challenge.createdAt.getTime(), expiresAt: challenge.expiresAt.getTime() };
  }

  async reserveOtpAttempt({ phone, purpose = "customer", now, maxAttempts }) {
    const result = await this.otpChallenges.findOneAndUpdate(
      {
        phone,
        purpose,
        expiresAt: { $gt: new Date(now) },
        attempts: { $lt: maxAttempts },
      },
      { $inc: { attempts: 1 } },
      { returnDocument: "after" },
    );
    const challenge = result?.value !== undefined ? result.value : result;
    if (!challenge) return null;
    return {
      ...challenge,
      createdAt: challenge.createdAt instanceof Date ? challenge.createdAt.getTime() : challenge.createdAt,
      expiresAt: challenge.expiresAt instanceof Date ? challenge.expiresAt.getTime() : challenge.expiresAt,
    };
  }

  async releaseOtpAttempt({ phone, purpose, codeHash, createdAt, reservedAttempt }) {
    const result = await this.otpChallenges.updateOne(
      {
        phone,
        purpose,
        codeHash,
        createdAt: new Date(createdAt),
        attempts: reservedAttempt,
      },
      { $inc: { attempts: -1 } },
    );
    return result.modifiedCount === 1;
  }

  async incrementOtpAttempts(phone) {
    await this.otpChallenges.updateOne({ phone }, { $inc: { attempts: 1 } });
  }

  async consumeOtpChallenge({ phone, codeHash, now, purpose = "customer", createdAt, reservedAttempt, maxAttempts }) {
    const result = await this.otpChallenges.deleteOne({
      phone,
      codeHash,
      purpose,
      createdAt: new Date(createdAt),
      expiresAt: { $gt: new Date(now) },
      attempts: { $gte: reservedAttempt, $lte: maxAttempts },
    });
    return result.deletedCount === 1;
  }

  async findOrCreateCustomer(phone) {
    const customer = await this.customers.findOneAndUpdate(
      { _id: phone },
      { $setOnInsert: { _id: phone, phone, name: "", createdAt: new Date(), updatedAt: new Date() } },
      { upsert: true, returnDocument: "after" },
    );
    const document = customer?.value || customer;
    return { id: String(document._id), phone: document.phone, name: document.name || "" };
  }

  async updateCustomerName(phone, name) {
    if (typeof name !== "string" || !name.trim()) return false;
    await this.customers.updateOne({ phone }, { $set: { name, updatedAt: new Date() } });
    return true;
  }

  async createSession(session) {
    await this.sessions.insertOne({
      tokenHash: session.tokenHash,
      customerId: session.customerId,
      createdAt: new Date(session.createdAt),
      expiresAt: new Date(session.expiresAt),
    });
  }

  async findSession(tokenHash, now) {
    const session = await this.sessions.findOne({ tokenHash, expiresAt: { $gt: new Date(now) } });
    if (!session) return null;
    const customer = await this.customers.findOne({ _id: session.customerId });
    if (!customer) return null;
    return {
      tokenHash: session.tokenHash,
      customerId: session.customerId,
      expiresAt: session.expiresAt.getTime(),
      customer: { id: String(customer._id), phone: customer.phone, name: customer.name || "" },
    };
  }

  async deleteSession(tokenHash) {
    await this.sessions.deleteOne({ tokenHash });
  }

  async createOrder(order) {
    await this.updateCustomerName(order.phone, order.customerName);
    const document = {
      ...order,
      _id: order.id,
      createdAt: new Date(order.createdAt),
      updatedAt: new Date(order.updatedAt),
    };
    delete document.id;
    await this.orders.insertOne(document);
    return publicOrder(document);
  }

  async findOrderByIdempotencyKey(customerId, idempotencyKey) {
    const document = await this.orders.findOne({ customerId, idempotencyKey });
    return document ? { order: publicOrder(document), fingerprint: document.idempotencyFingerprint } : null;
  }

  async createOrderIdempotent(order) {
    const document = {
      ...order,
      _id: order.id,
      createdAt: new Date(order.createdAt),
      updatedAt: new Date(order.updatedAt),
    };
    delete document.id;
    try {
      await this.orders.insertOne(document);
    } catch (error) {
      if (error?.code !== 11000) throw error;
      const existing = await this.findOrderByIdempotencyKey(order.customerId, order.idempotencyKey);
      if (!existing) throw error;
      return { ...existing, created: false };
    }
    await this.updateCustomerName(order.phone, order.customerName);
    return { order: publicOrder(document), fingerprint: order.idempotencyFingerprint, created: true };
  }

  async listOrdersWithActiveFirst(baseFilter, terminalLimit) {
    const activeFilter = { ...baseFilter, orderMode: { $ne: "print" }, status: { $in: ACTIVE_ORDER_STATUSES } };
    const terminalFilter = { ...baseFilter, $or: [{ orderMode: "print" }, { status: { $nin: ACTIVE_ORDER_STATUSES } }] };
    const [active, terminal] = await Promise.all([
      this.orders.find(activeFilter).sort({ createdAt: -1 }).toArray(),
      this.orders.find(terminalFilter).sort({ createdAt: -1 }).limit(terminalLimit).toArray(),
    ]);
    return [
      ...active.map(publicOrder).sort(newestFirst),
      ...terminal.map(publicOrder).sort(newestFirst),
    ];
  }

  async listOrdersByCustomer(customerId) {
    return this.listOrdersWithActiveFirst({ customerId }, 100);
  }

  async findOrderByCustomer(orderId, customerId) {
    return publicOrder(await this.orders.findOne({ _id: orderId, customerId }));
  }

  async deleteOrder(orderId, customerId, expectedStatus) {
    const result = await this.orders.deleteOne({ _id: orderId, customerId, status: expectedStatus });
    return result.deletedCount === 1;
  }

  async cancelOrder(orderId, customerId, expectedStatus, cancelledAt) {
    const result = await this.orders.updateOne(
      { _id: orderId, customerId, status: expectedStatus, orderMode: { $ne: "print" } },
      { $set: { status: "Cancelled", cancelledAt: new Date(cancelledAt), updatedAt: new Date(cancelledAt) } },
    );
    return result.modifiedCount === 1;
  }

  async cancelOrderByAdmin(orderId, cancelledAt) {
    const result = await this.orders.findOneAndUpdate(
      { _id: orderId, status: { $in: ["Order Received", "Preparing", "Out for Delivery"] }, orderMode: { $ne: "print" } },
      { $set: { status: "Cancelled", cancelledAt: new Date(cancelledAt), updatedAt: new Date(cancelledAt) } },
      { returnDocument: "after" },
    );
    const document = result?.value || result;
    return publicOrder(document);
  }

  async updateOrderStatus(orderId, expectedStatus, status, updatedAt) {
    const result = await this.orders.findOneAndUpdate(
      { _id: orderId, status: expectedStatus, orderMode: { $ne: "print" } },
      { $set: { status, updatedAt: new Date(updatedAt) } },
      { returnDocument: "after" },
    );
    const document = result?.value || result;
    return publicOrder(document);
  }
}
