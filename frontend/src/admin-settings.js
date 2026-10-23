export function taxRateInputToBps(value) {
  return Math.round(Number(value || 0) * 100);
}

export function settingsFormPayload(settings) {
  return {
    revision: settings.revision,
    isOpen: Boolean(settings.isOpen),
    customerOrderingEnabled: Boolean(settings.customerOrderingEnabled),
    deliveryFee: Number(settings.deliveryFee),
    minimumOrder: Number(settings.minimumOrder),
    taxRateBps: Number(settings.taxRateBps || 0),
    deliveryPincodes: String(settings.deliveryPincodes || "").split(/[\s,]+/).map((pin) => pin.trim()).filter(Boolean),
  };
}
