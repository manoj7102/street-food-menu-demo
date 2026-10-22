function toPaise(value) {
  const amount = Number(value);
  return Number.isFinite(amount) && amount >= 0 ? Math.round(amount * 100) : 0;
}

function formatPaise(value) {
  const amount = value / 100;
  return amount.toLocaleString("en-IN", {
    minimumFractionDigits: value % 100 === 0 ? 0 : 2,
    maximumFractionDigits: 2,
  });
}

export function calculateCheckoutQuote(subtotal, settings = {}) {
  const subtotalPaise = toPaise(subtotal);
  const deliveryFeePaise = settings.customerOrderingEnabled === false ? 0 : toPaise(settings.deliveryFee);
  const taxRateBps = Number.isInteger(Number(settings.taxRateBps)) ? Number(settings.taxRateBps) : 0;
  const taxPaise = Math.round((subtotalPaise * Math.max(0, taxRateBps)) / 10000);
  return {
    subtotalPaise,
    deliveryFeePaise,
    taxPaise,
    totalPaise: subtotalPaise + deliveryFeePaise + taxPaise,
  };
}

export function withExpectedTotal(checkout, quote) {
  return { ...checkout, expectedTotalPaise: quote.totalPaise };
}

export async function refreshAfterQuoteChange(result, { reloadMenu, reloadStoreSettings }) {
  if (result?.code !== "QUOTE_CHANGED") return null;
  await Promise.allSettled([reloadMenu(), reloadStoreSettings()]);
  const totalPaise = result.quote?.totalPaise;
  if (!Number.isInteger(totalPaise) || totalPaise < 0) {
    return "Prices or delivery charges changed. Review your refreshed bag and place the order again.";
  }
  return `Prices or delivery charges changed. Your bag now totals ₹${formatPaise(totalPaise)}. Review it and place the order again.`;
}
