import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";

const source = (file) => readFile(new URL(`../${file}`, import.meta.url), "utf8");

test("the receipt close control wins the receipt child positioning rule", async () => {
  const styles = await source("src/styles.css");
  const positionedChildren = styles.indexOf(".print-receipt > :not(.print-receipt__watermarks)");
  const explicitClose = styles.indexOf(".print-receipt > .modal-close");

  assert.ok(positionedChildren >= 0, "receipt content should stay above the watermark");
  assert.ok(explicitClose > positionedChildren, "the later close rule must win the equal-specificity cascade");
  assert.match(styles.slice(explicitClose, styles.indexOf("}", explicitClose) + 1), /position:\s*absolute/);
});

test("the thermal receipt uses valid print page CSS and a 55 mm printable body", async () => {
  const styles = await source("src/styles.css");
  const printStyles = styles.slice(styles.indexOf("@media print"));

  assert.doesNotMatch(printStyles, /@page\s*\{[^}]*size:\s*58mm\s+auto/);
  assert.match(printStyles, /@page\s*\{\s*size:\s*auto;\s*margin:\s*1\.5mm;\s*\}/);
  assert.match(printStyles, /\.print-receipt\s*\{[^}]*width:\s*55mm;[^}]*max-width:\s*55mm;/s);
});

test("opening the receipt keeps it reviewable until the user presses Print receipt", async () => {
  const app = await source("src/App.jsx");

  assert.equal((app.match(/window\.print\(\)/g) || []).length, 1);
  assert.match(app, /Print receipt<\/button>/);
  assert.doesNotMatch(app, /setTimeout\(\(\) => window\.print\(\)/);
});
