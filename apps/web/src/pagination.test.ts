import assert from "node:assert/strict";
import test from "node:test";
import { firstPage, nextPage, PAGE_SIZE } from "./pagination.ts";

test("pinning a selected record outside page one does not skip the page cursor", () => {
  const records = Array.from({ length: PAGE_SIZE + 1 }, (_, index) => ({ id: String(index).padStart(3, "0"), version: 1 }));
  const first = firstPage(records.slice(0, PAGE_SIZE), records.at(-1));
  assert.equal(first.items.length, 101);
  assert.equal(first.cursor, "099");
  assert.equal(first.hasMore, true);
  const final = nextPage(first, [{ id: "100", version: 2 }]);
  assert.equal(final.items.length, 101);
  assert.equal(final.items.at(-1)?.version, 2);
  assert.equal(final.hasMore, false);
});

test("an empty final page keeps pinned selections and ends continuation", () => {
  const first = firstPage(Array.from({ length: PAGE_SIZE }, (_, index) => ({ id: String(index) })), { id: "selected" });
  const final = nextPage(first, []);
  assert.deepEqual(final.items, first.items);
  assert.equal(final.cursor, first.cursor);
  assert.equal(final.hasMore, false);
});
