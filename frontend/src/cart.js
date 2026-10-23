export const MAX_CART_PRODUCTS = 30;

export function normalizeCart(candidate, menu) {
  if (!candidate || typeof candidate !== "object" || Array.isArray(candidate)) return {};
  const knownIds = new Set(menu.filter((item) => item.availableForOrder !== false).map((item) => item.id));
  return Object.fromEntries(Object.entries(candidate).filter(([id, quantity]) =>
    knownIds.has(id) && Number.isInteger(quantity) && quantity > 0 && quantity <= 99,
  ).slice(0, MAX_CART_PRODUCTS));
}

export function changeQuantity(cart, id, delta) {
  if (delta > 0 && !cart[id] && Object.keys(cart).length >= MAX_CART_PRODUCTS) return cart;
  const quantity = Math.max(0, Math.min(99, (cart[id] || 0) + delta));
  const next = { ...cart };
  if (quantity) next[id] = quantity;
  else delete next[id];
  return next;
}

export function calculateCart(menu, cart) {
  return menu.reduce((summary, item) => {
    const quantity = cart[item.id] || 0;
    summary.count += quantity;
    summary.total += item.price * quantity;
    return summary;
  }, { count: 0, total: 0 });
}

export function minimumOrderablePrice(menu) {
  const prices = menu
    .filter((item) => item.availableForOrder !== false)
    .map((item) => item.price)
    .filter((price) => typeof price === "number" && Number.isFinite(price) && price >= 0);
  return prices.length ? Math.min(...prices) : null;
}

export function filterMenu(menu, { category = "all", query = "" } = {}) {
  const normalizedQuery = query.trim().toLowerCase();
  return menu.filter((item) =>
    (category === "all" || item.category === category)
    && (!normalizedQuery || `${item.name} ${item.description}`.toLowerCase().includes(normalizedQuery)),
  );
}
