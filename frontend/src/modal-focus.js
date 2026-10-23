const FOCUSABLE = 'a[href], button, input, select, textarea, [tabindex]';

export function activateModalFocus({ dialog, documentObject = globalThis.document, initialFocus, restoreFocus } = {}) {
  if (!dialog || !documentObject) return () => {};
  const previousFocus = documentObject.activeElement;
  const previousOverflow = documentObject.body.style?.overflow;
  if (documentObject.body.style) documentObject.body.style.overflow = "hidden";
  const background = [];
  let branch = dialog;
  while (branch.parentElement) {
    for (const sibling of branch.parentElement.children) {
      if (sibling === branch) continue;
      background.push({ node: sibling, inert: sibling.inert, ariaHidden: sibling.getAttribute("aria-hidden") });
      sibling.inert = true;
      sibling.setAttribute("aria-hidden", "true");
    }
    branch = branch.parentElement;
    if (branch === documentObject.body) break;
  }
  const focusable = () => [...dialog.querySelectorAll(FOCUSABLE)].filter((node) =>
    !node.disabled && !node.hidden && node.tabIndex >= 0 && node.getClientRects().length > 0,
  );
  const focusFirst = () => (focusable()[0] || dialog).focus();
  const handleTab = (event) => {
    if (event.key !== "Tab") return;
    const nodes = focusable();
    const current = documentObject.activeElement;
    if (!nodes.length) { event.preventDefault(); dialog.focus(); return; }
    if (event.shiftKey && (current === nodes[0] || !nodes.includes(current))) {
      event.preventDefault(); nodes.at(-1).focus();
    } else if (!event.shiftKey && (current === nodes.at(-1) || !nodes.includes(current))) {
      event.preventDefault(); nodes[0].focus();
    }
  };
  const handleFocus = (event) => { if (!dialog.contains(event.target)) focusFirst(); };
  documentObject.addEventListener("keydown", handleTab);
  documentObject.addEventListener("focusin", handleFocus);
  if (initialFocus && dialog.contains(initialFocus)) initialFocus.focus();
  else focusFirst();
  return () => {
    documentObject.removeEventListener("keydown", handleTab);
    documentObject.removeEventListener("focusin", handleFocus);
    for (const { node, inert, ariaHidden } of background) {
      node.inert = inert;
      if (ariaHidden === null) node.removeAttribute("aria-hidden");
      else node.setAttribute("aria-hidden", ariaHidden);
    }
    if (documentObject.body.style) documentObject.body.style.overflow = previousOverflow || "";
    const target = previousFocus?.isConnected ? previousFocus : restoreFocus;
    if (target?.isConnected && !target.inert) target.focus();
  };
}
