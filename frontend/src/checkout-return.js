export function selectCheckoutAddress(addresses, requestedAddressId = "") {
  const savedAddresses = Array.isArray(addresses) ? addresses : [];
  if (requestedAddressId) {
    const requestedAddress = savedAddresses.find((address) => address.id === requestedAddressId);
    if (requestedAddress) return requestedAddress;
  }
  return savedAddresses.find((address) => address.isDefault) || savedAddresses[0] || null;
}

export function checkoutReturnLocation(href) {
  const url = new URL(href, "http://localhost");
  url.searchParams.delete("continue");
  url.searchParams.delete("address");
  return `${url.pathname}${url.search}${url.hash}`;
}
