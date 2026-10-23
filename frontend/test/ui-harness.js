import { readFile } from "node:fs/promises";
import vm from "node:vm";
import { build } from "esbuild";
import { fileURLToPath } from "node:url";

// A small hook host keeps these flow tests dependency-free; network and browser
// boundaries are controlled, while component handlers and effects run unchanged.
export async function renderComponent(file, globals = {}) {
  const source = await readFile(new URL(`../src/${file}`, import.meta.url), "utf8");
  const slots = [], pending = [];
  let cursor = 0, tree;
  const changed = (a, b) => !a || !b || a.length !== b.length || a.some((value, i) => !Object.is(value, b[i]));
  const hooks = {
    useState(initial) {
      const index = cursor++;
      if (!(index in slots)) slots[index] = typeof initial === "function" ? initial() : initial;
      return [slots[index], (next) => { slots[index] = typeof next === "function" ? next(slots[index]) : next; }];
    },
    useRef(initial) { const index = cursor++; return slots[index] ||= { current: initial }; },
    useMemo(fn, deps) {
      const index = cursor++;
      if (changed(slots[index]?.deps, deps)) slots[index] = { deps, value: fn() };
      return slots[index].value;
    },
    useCallback(fn, deps) { return hooks.useMemo(() => fn, deps); },
    useEffect(fn, deps) {
      const index = cursor++;
      if (changed(slots[index]?.deps, deps)) {
        const prior = slots[index];
        slots[index] = { deps };
        pending.push(() => { prior?.cleanup?.(); slots[index].cleanup = fn(); });
      }
    },
  };
  const React = { createElement: (type, props, ...children) => ({ type, props: props || {}, children: children.flat(Infinity).filter((value) => value !== null && value !== undefined && value !== false) }), Fragment: "fragment" };
  const document = { body: { style: {}, classList: { add() {}, remove() {} } }, addEventListener() {}, removeEventListener() {}, querySelector: () => null, ...globals.document };
  const window = { location: { href: "https://king.example/", search: "", assign() {}, replace() {} }, history: { replaceState() {} }, setTimeout: () => 1, clearTimeout() {}, setInterval: () => 1, clearInterval() {}, requestAnimationFrame: () => 1, cancelAnimationFrame() {}, ...globals.window };
  const context = vm.createContext({ module: { exports: {} }, React, document, window, URL, URLSearchParams, console, setInterval: window.setInterval, clearInterval: window.clearInterval, localStorage: { getItem: () => null, setItem() {} }, ...globals, document, window,
    require: (name) => { if (name === "react") return hooks; throw new Error(`Unexpected dependency: ${name}`); },
  });
  const compiled = await build({ stdin: { contents: source, loader: "jsx", resolveDir: fileURLToPath(new URL("../src/", import.meta.url)) }, bundle: true, write: false, format: "cjs", external: ["react"] });
  vm.runInContext(compiled.outputFiles[0].text, context);
  const render = () => { cursor = 0; tree = context.module.exports.default(); return tree; };
  render();
  return {
    window,
    render,
    async flush() { for (let i = 0; i < 5; i++) { while (pending.length) pending.shift()(); await new Promise(setImmediate); render(); } },
    all(predicate) {
      const found = [];
      const visit = (node) => { if (!node || typeof node !== "object") return; if (predicate(node)) found.push(node); node.children?.forEach(visit); };
      visit(tree); return found;
    },
    text() { const text = (node) => node && typeof node === "object" ? (node.children || []).map(text).join(" ") : String(node ?? ""); return text(tree); },
    dispose() { for (const slot of slots) slot?.cleanup?.(); },
  };
}

export const jsonResponse = (body, status = 200, headers = {}) => ({ ok: status >= 200 && status < 300, status, json: async () => body, headers: { get: (key) => headers[key] || null } });
