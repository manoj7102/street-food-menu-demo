import assert from "node:assert/strict";
import { test } from "node:test";
import { MongoRepository } from "../src/mongo-repository.js";

function matches(document, filter) {
  return Object.entries(filter).every(([key, expected]) => {
    if (expected && typeof expected === "object" && "$ne" in expected) return document[key] !== expected.$ne;
    return document[key] === expected;
  });
}

class AddressCollection {
  constructor() {
    this.documents = new Map();
    this.vanishBeforeDefault = new Set();
  }

  assertUniqueDefault(candidate, ignoredId = null) {
    if (candidate.isDefault !== true) return;
    const conflict = [...this.documents.values()].find((document) => document._id !== ignoredId
      && document.customerId === candidate.customerId && document.isDefault === true);
    if (conflict) throw Object.assign(new Error("duplicate default"), { code: 11000 });
  }

  async insertOne(document) {
    this.assertUniqueDefault(document);
    this.documents.set(document._id, { ...document });
  }

  async findOne(filter, options = {}) {
    const found = [...this.documents.values()].filter((document) => matches(document, filter));
    if (options.sort) {
      found.sort((left, right) => {
        const createdDifference = Number(left.createdAt) - Number(right.createdAt);
        return createdDifference || String(left._id).localeCompare(String(right._id));
      });
    }
    return found[0] ? { ...found[0] } : null;
  }

  async updateMany(filter, update) {
    for (const [id, document] of this.documents) {
      if (matches(document, filter)) this.documents.set(id, { ...document, ...update.$set });
    }
  }

  async findOneAndUpdate(filter, update) {
    const current = [...this.documents.values()].find((document) => matches(document, filter));
    if (!current) return null;
    if (update.$set.isDefault === true && this.vanishBeforeDefault.delete(current._id)) {
      this.documents.delete(current._id);
      return null;
    }
    const next = { ...current, ...update.$set };
    this.assertUniqueDefault(next, current._id);
    this.documents.set(current._id, next);
    return { ...next };
  }

  async findOneAndDelete(filter) {
    const current = [...this.documents.values()].find((document) => matches(document, filter));
    if (!current) return null;
    this.documents.delete(current._id);
    return { ...current };
  }

  defaults(customerId) {
    return [...this.documents.values()].filter((document) => document.customerId === customerId && document.isDefault === true);
  }
}

function address(id, customerId = "customer-1", isDefault = false, createdAt = 1) {
  return { id, customerId, label: id, isDefault, createdAt, updatedAt: createdAt };
}

function repositoryWithAddresses(addresses) {
  return new MongoRepository({ collection: () => addresses });
}

test("the first saved address becomes the customer's default", async () => {
  const addresses = new AddressCollection();
  const repository = repositoryWithAddresses(addresses);

  const first = await repository.createAddress(address("home", "customer-1", false, 1));
  const second = await repository.createAddress(address("work", "customer-1", false, 2));

  assert.equal(first.isDefault, true);
  assert.equal(second.isDefault, false);
  assert.deepEqual(addresses.defaults("customer-1").map(({ _id }) => _id), ["home"]);
});

test("concurrent default changes leave at most one default per customer", async () => {
  const addresses = new AddressCollection();
  const repository = repositoryWithAddresses(addresses);
  await repository.createAddress(address("home", "customer-1", false, 1));
  await repository.createAddress(address("work", "customer-1", false, 2));
  await repository.createAddress(address("other", "customer-1", false, 3));

  await Promise.all([
    repository.updateAddress("work", "customer-1", { isDefault: true, updatedAt: 4 }),
    repository.updateAddress("other", "customer-1", { isDefault: true, updatedAt: 5 }),
  ]);

  assert.equal(addresses.defaults("customer-1").length, 1);
});

test("deleting the default promotes the oldest remaining address", async () => {
  const addresses = new AddressCollection();
  const repository = repositoryWithAddresses(addresses);
  await repository.createAddress(address("home", "customer-1", false, 1));
  await repository.createAddress(address("work", "customer-1", false, 2));
  await repository.createAddress(address("other", "customer-1", false, 3));
  await repository.updateAddress("work", "customer-1", { isDefault: true, updatedAt: 4 });

  assert.equal(await repository.deleteAddress("work", "customer-1"), true);
  assert.deepEqual(addresses.defaults("customer-1").map(({ _id }) => _id), ["home"]);
});

test("default promotion retries when the selected replacement is concurrently deleted", async () => {
  const addresses = new AddressCollection();
  const repository = repositoryWithAddresses(addresses);
  await repository.createAddress(address("home", "customer-1", false, 1));
  await repository.createAddress(address("work", "customer-1", false, 2));
  await repository.createAddress(address("other", "customer-1", false, 3));
  addresses.vanishBeforeDefault.add("work");

  assert.equal(await repository.deleteAddress("home", "customer-1"), true);
  assert.deepEqual(addresses.defaults("customer-1").map(({ _id }) => _id), ["other"]);
});
