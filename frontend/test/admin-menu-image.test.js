import test from "node:test";
import assert from "node:assert/strict";

async function imageHelpers() {
  try {
    return await import("../src/admin-menu-image.js");
  } catch (error) {
    assert.fail(`The admin menu image helpers must be available: ${error.message}`);
  }
}

const imageFile = (overrides = {}) => ({
  name: "vada-pav.jpg",
  type: "image/jpeg",
  size: 250_000,
  ...overrides,
});

test("new menu items require a JPEG, PNG, or WebP image no larger than 5 MB", async () => {
  const { validateMenuImage } = await imageHelpers();

  assert.equal(validateMenuImage(null, { required: true }), "Choose an image for the new menu item.");
  assert.equal(validateMenuImage(imageFile({ type: "image/gif" }), { required: true }), "Choose a JPEG, PNG, or WebP image.");
  assert.equal(validateMenuImage(imageFile({ size: 5 * 1024 * 1024 + 1 }), { required: true }), "Choose an image that is 5 MB or smaller.");
  assert.equal(validateMenuImage(imageFile(), { required: true }), "");
});

test("an existing menu item keeps its saved image when no replacement is selected", async () => {
  const { validateMenuImage } = await imageHelpers();
  assert.equal(validateMenuImage(null, { required: false }), "");
});

test("an unfinished new item still requires an image when it is retried as an edit", async () => {
  const { saveMenuProduct } = await imageHelpers();
  let requests = 0;

  await assert.rejects(
    saveMenuProduct({
      editingId: "new-vadapav",
      product: { name: "New Vadapav", category: "vadapav", price: "35", description: "", image: "" },
      imageFile: null,
      requestJson: async () => { requests += 1; return { item: { id: "new-vadapav" } }; },
    }),
    /Choose an image for the new menu item/,
  );
  assert.equal(requests, 0);
});

test("the save workflow refuses to create an image-less menu item before calling the API", async () => {
  const { saveMenuProduct } = await imageHelpers();
  let requests = 0;

  await assert.rejects(
    saveMenuProduct({
      editingId: "",
      product: { name: "Classic Vadapav", category: "vadapav", price: "25", description: "" },
      imageFile: null,
      requestJson: async () => { requests += 1; return { item: { id: "classic-vadapav" } }; },
    }),
    /Choose an image for the new menu item/,
  );
  assert.equal(requests, 0);
});

test("image previews expose an object URL and revoke it when disposed", async () => {
  const { createMenuImagePreview } = await imageHelpers();
  const revoked = [];
  const preview = createMenuImagePreview(imageFile(), {
    createObjectURL: () => "blob:menu-preview",
    revokeObjectURL: (url) => revoked.push(url),
  });

  assert.equal(preview.url, "blob:menu-preview");
  preview.dispose();
  preview.dispose();
  assert.deepEqual(revoked, ["blob:menu-preview"]);
});

test("a new menu item is created once and then receives its raw image upload", async () => {
  const { saveMenuProduct } = await imageHelpers();
  const calls = [];
  const file = imageFile();

  const result = await saveMenuProduct({
    editingId: "",
    product: { name: "Classic Vadapav", category: "vadapav", price: "25", description: "Fresh and hot." },
    imageFile: file,
    requestJson: async (url, method, body) => {
      calls.push({ kind: "json", url, method, body });
      return { item: { id: "classic-vadapav" } };
    },
    uploadImage: async (id, uploadedFile) => {
      calls.push({ kind: "image", id, file: uploadedFile });
      return { item: { id, image: "/api/menu/classic-vadapav/image" } };
    },
  });

  assert.equal(result.itemId, "classic-vadapav");
  assert.deepEqual(calls, [
    {
      kind: "json",
      url: "/api/admin/menu",
      method: "POST",
      body: { name: "Classic Vadapav", category: "vadapav", price: 25, description: "Fresh and hot." },
    },
    { kind: "image", id: "classic-vadapav", file },
  ]);
});

test("a failed image upload reports the created item id so retrying edits instead of duplicating it", async () => {
  const { saveMenuProduct } = await imageHelpers();
  let creates = 0;
  const file = imageFile();

  await assert.rejects(
    saveMenuProduct({
      editingId: "",
      product: { name: "Classic Vadapav", category: "vadapav", price: "25", description: "" },
      imageFile: file,
      requestJson: async () => {
        creates += 1;
        return { item: { id: "classic-vadapav" } };
      },
      uploadImage: async () => { throw new Error("Upload offline"); },
    }),
    (error) => {
      assert.equal(error.savedItemId, "classic-vadapav");
      assert.match(error.message, /details were saved.*image upload failed/i);
      return true;
    },
  );
  assert.equal(creates, 1);

  const retryCalls = [];
  await saveMenuProduct({
    editingId: "classic-vadapav",
    product: { name: "Classic Vadapav", category: "vadapav", price: "25", description: "" },
    imageFile: file,
    requestJson: async (url, method) => { retryCalls.push({ url, method }); return { item: { id: "classic-vadapav" } }; },
    uploadImage: async (id) => { retryCalls.push({ id }); return { item: { id } }; },
  });

  assert.deepEqual(retryCalls, [
    { url: "/api/admin/menu/classic-vadapav", method: "PATCH" },
    { id: "classic-vadapav" },
  ]);
});

test("raw image upload uses the authenticated PUT image endpoint", async () => {
  const { uploadMenuImage } = await imageHelpers();
  const file = imageFile({ type: "image/webp" });
  const calls = [];
  const result = await uploadMenuImage("classic-vadapav", file, async (url, options) => {
    calls.push({ url, options });
    return new Response(JSON.stringify({ item: { id: "classic-vadapav" } }), {
      status: 200,
      headers: { "Content-Type": "application/json" },
    });
  });

  assert.equal(result.item.id, "classic-vadapav");
  assert.equal(calls[0].url, "/api/admin/menu/classic-vadapav/image");
  assert.equal(calls[0].options.method, "PUT");
  assert.equal(calls[0].options.credentials, "same-origin");
  assert.equal(calls[0].options.headers["Content-Type"], "image/webp");
  assert.equal(calls[0].options.body, file);
});

