export const MENU_IMAGE_ACCEPT = "image/jpeg,image/png,image/webp";
export const MAX_MENU_IMAGE_BYTES = 5 * 1024 * 1024;

const ALLOWED_MENU_IMAGE_TYPES = new Set(MENU_IMAGE_ACCEPT.split(","));

export function validateMenuImage(file, { required = false } = {}) {
  if (!file) return required ? "Choose an image for the new menu item." : "";
  if (!ALLOWED_MENU_IMAGE_TYPES.has(file.type)) return "Choose a JPEG, PNG, or WebP image.";
  if (file.size > MAX_MENU_IMAGE_BYTES) return "Choose an image that is 5 MB or smaller.";
  return "";
}

export function createMenuImagePreview(file, urlApi = globalThis.URL) {
  const url = urlApi.createObjectURL(file);
  let active = true;
  return {
    url,
    dispose() {
      if (!active) return;
      active = false;
      urlApi.revokeObjectURL(url);
    },
  };
}

async function readJson(response) {
  try { return await response.json(); } catch { return {}; }
}

export async function uploadMenuImage(itemId, file, fetchImpl = globalThis.fetch) {
  const response = await fetchImpl(`/api/admin/menu/${encodeURIComponent(itemId)}/image`, {
    method: "PUT",
    credentials: "same-origin",
    headers: { "Content-Type": file.type },
    body: file,
  });
  const result = await readJson(response);
  if (!response.ok) throw new Error(result.error || "The image could not be uploaded.");
  return result;
}

export async function saveMenuProduct({ editingId, product, imageFile, requestJson, uploadImage = uploadMenuImage }) {
  const imageError = validateMenuImage(imageFile, { required: !editingId || !product.image });
  if (imageError) throw new Error(imageError);
  const itemUrl = editingId ? `/api/admin/menu/${encodeURIComponent(editingId)}` : "/api/admin/menu";
  const saved = await requestJson(itemUrl, editingId ? "PATCH" : "POST", {
    name: product.name,
    category: product.category,
    price: Number(product.price),
    description: product.description,
  });
  const itemId = editingId || saved.item?.id;
  if (!itemId) throw new Error("The saved menu item did not include an id.");

  if (imageFile) {
    try {
      await uploadImage(itemId, imageFile);
    } catch (cause) {
      const error = new Error(`The menu details were saved, but the image upload failed. Choose the image and save again. ${cause.message || ""}`.trim());
      error.savedItemId = itemId;
      error.cause = cause;
      throw error;
    }
  }

  return { itemId, created: !editingId };
}

