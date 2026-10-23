import assert from "node:assert/strict";
import test from "node:test";

test("modal scope focuses, traps Tab, blocks background interaction and restores focus", async () => {
  let modal;
  try { modal = await import("../src/modal-focus.js"); } catch { modal = {}; }
  assert.equal(typeof modal.activateModalFocus, "function", "modal focus management must be available");
  const listeners = {};
  const document = { activeElement: null, addEventListener(type, handler) { listeners[type] = handler; }, removeEventListener(type) { delete listeners[type]; } };
  function element(parentElement = null) {
    const attributes = new Map();
    const node = { parentElement, children: [], inert: false, disabled: false, hidden: false, isConnected: true, tabIndex: 0,
      focus() { document.activeElement = node; }, getClientRects: () => [1],
      getAttribute: (name) => attributes.has(name) ? attributes.get(name) : null,
      setAttribute: (name, value) => attributes.set(name, value), removeAttribute: (name) => attributes.delete(name),
      contains(other) { return node === other || node.children.some((child) => child.contains(other)); },
    };
    parentElement?.children.push(node); return node;
  }
  const body = element(); document.body = body;
  const root = element(body), background = element(root), trigger = element(background), backdrop = element(root), dialog = element(backdrop);
  const first = element(dialog), disabled = element(dialog), last = element(dialog);
  disabled.disabled = true;
  dialog.querySelectorAll = () => [first, disabled, last];
  background.setAttribute("aria-hidden", "false");
  trigger.focus();
  const cleanup = modal.activateModalFocus({ dialog, documentObject: document });
  assert.equal(document.activeElement, first);
  assert.equal(background.inert, true);
  assert.equal(background.getAttribute("aria-hidden"), "true");
  let prevented = false;
  last.focus(); listeners.keydown({ key: "Tab", shiftKey: false, preventDefault() { prevented = true; } });
  assert.equal(document.activeElement, first); assert.equal(prevented, true);
  listeners.keydown({ key: "Tab", shiftKey: true, preventDefault() {} });
  assert.equal(document.activeElement, last);
  trigger.focus(); listeners.focusin({ target: trigger });
  assert.equal(document.activeElement, first);
  cleanup();
  assert.equal(document.activeElement, trigger);
  assert.equal(background.inert, false);
  assert.equal(background.getAttribute("aria-hidden"), "false");
  assert.deepEqual(Object.keys(listeners), []);
  const fallback = element(background);
  const cleanupAfterSubmit = modal.activateModalFocus({ dialog, documentObject: document, restoreFocus: fallback });
  trigger.isConnected = false;
  cleanupAfterSubmit();
  assert.equal(document.activeElement, fallback, "closing a receipt must restore focus even after its checkout trigger unmounts");
});
