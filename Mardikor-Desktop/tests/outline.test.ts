import assert from "node:assert/strict";
import { test } from "node:test";
import {
  buildOutline,
  buildNodeOutline,
  buildFileTree,
  changedOutlineNodes,
  moveOutlineNode,
  recoverOutline,
  moveOutline,
  moveOutlineToIndex,
  adjustOutline,
  removeOutline,
} from "../shared/tree";
import type { MdkEntry } from "../shared/mdk";
const fixture = (): MdkEntry[] => [
  { id: "a", path: "markdown/a.md", position: "1" },
  { id: "b", path: "markdown/b.md", position: "1.1" },
  { id: "c", path: "markdown/c.md", position: "1.1.1" },
  { id: "d", path: "markdown/d.md", position: "2" },
  { id: "e", path: "markdown/e.md", position: "3" },
];
test("tree hierarchy follows explicit positions, including missing parent entries", () => {
  const tree = buildOutline([
    { id: "child", path: "markdown/a.md", position: "2.10" },
    { id: "sibling", path: "markdown/b.md", position: "2.2" },
  ]);
  assert.equal(tree[0].position, "2");
  assert.equal(tree[0].entry, undefined);
  assert.deepEqual(
    tree[0].children.map((n) => n.entry?.id),
    ["sibling", "child"],
  );
});
test("dragging a subtree changes order and parent while preserving stable IDs and relative depth", () => {
  const moved = moveOutline(fixture(), "a", "2", "inside");
  assert.deepEqual(
    moved.map((e) => [e.id, e.position]),
    [
      ["d", "1"],
      ["a", "1.1"],
      ["b", "1.1.1"],
      ["c", "1.1.1.1"],
      ["e", "2"],
    ],
  );
  assert.deepEqual(
    new Set(moved.map((e) => e.id)),
    new Set(fixture().map((e) => e.id)),
  );
  const restored = adjustOutline(moved, "a", "outdent");
  assert.deepEqual(
    restored.map((e) => [e.id, e.position]),
    [
      ["d", "1"],
      ["a", "2"],
      ["b", "2.1"],
      ["c", "2.1.1"],
      ["e", "3"],
    ],
  );
});
test("drop before and after operates on complete subtrees", () => {
  const result = moveOutline(fixture(), "a", "3", "after");
  assert.deepEqual(
    result.map((e) => e.id),
    ["d", "e", "a", "b", "c"],
  );
  assert.equal(result.find((e) => e.id === "c")?.position, "3.1.1");
  assert.deepEqual(moveOutlineToIndex(fixture(), "a", null, 1), fixture());
  assert.equal(
    moveOutlineToIndex(fixture(), "d", "1", 0).find((e) => e.id === "d")
      ?.position,
    "1.1",
  );
});
test("cycles and depth beyond the implementation limit leave entries unchanged", () => {
  const entries = fixture(),
    before = structuredClone(entries);
  assert.throws(() => moveOutline(entries, "a", "1.1", "inside"));
  const position = Array(128).fill("1").join(".");
  const deep = [
    { id: "root", path: "markdown/root.md", position },
    { id: "next", path: "markdown/next.md", position: "2" },
  ];
  assert.throws(() => moveOutline(deep, "next", position, "inside"));
  assert.deepEqual(entries, before);
});
test("physical explorer builds folders independently of logical outline positions", () => {
  const tree = buildFileTree([
    { path: "settings.toml", kind: "control", bytes: 12 },
    { path: "markdown/part/中文.md", kind: "markdown", bytes: 7 },
    { path: "meta", kind: "directory", bytes: 0 },
  ]);
  assert.deepEqual(
    tree.map((n) => n.name),
    ["markdown", "meta", "settings.toml"],
  );
  assert.equal(tree[0].children[0].children[0].path, "markdown/part/中文.md");
});

test("deletion promotes only actual children and retains unrelated missing-parent branches", () => {
  const entries = [
    ...fixture(),
    { id: "gap", path: "markdown/gap.md", position: "8.2" },
  ];
  const result = removeOutline(entries, "a");
  assert.deepEqual(
    result.map((e) => [e.id, e.position]),
    [
      ["b", "1"],
      ["c", "1.1"],
      ["d", "2"],
      ["e", "3"],
      ["gap", "4.1"],
    ],
  );
});

test("v2 moves change only the moved node when the destination has an order gap", () => {
  const entries = fixture().map((entry, i) => ({
    ...entry,
    parent: entry.id === "b" ? "a" : entry.id === "c" ? "b" : undefined,
    order: (i + 1) * 10,
  }));
  assert.strictEqual(moveOutlineNode(entries, "a", null, "d"), entries);
  assert.throws(() => moveOutlineNode(entries, "a", "c", null));
  const reordered = moveOutlineNode(entries, "e", null, "d");
  assert.deepEqual(changedOutlineNodes(entries, reordered), [
    { id: "e", parent: null, order: 25 },
  ]);
  const nested = moveOutlineNode(reordered, "a", "d", null);
  assert.deepEqual(nested.map(({ id, position }) => [id, position]), [
    ["e", "1"], ["d", "2"], ["a", "2.1"], ["b", "2.1.1"], ["c", "2.1.1.1"],
  ]);
  assert.deepEqual(changedOutlineNodes(reordered, nested), [
    { id: "a", parent: "d", order: 1024 },
  ]);
  assert.equal(buildNodeOutline(nested)[1].children[0].children[0].entry?.id, "b");
  const recovered = recoverOutline(entries, nested);
  assert.deepEqual(recovered.map(({ id, position }) => [id, position]), nested.map(({ id, position }) => [id, position]));
  assert.equal(recovered.find(({ id }) => id === "b")?.order, 20);
  assert.equal(recovered.find(({ id }) => id === "c")?.order, 30);
});

test("v2 moves of many aliases reassign only the destination siblings when keys have no room", () => {
  const aliases: MdkEntry[] = Array.from({ length: 5000 }, (_, index) => ({
    id: `n${index + 1}`,
    path: "markdown/shared.md",
    documentId: "shared",
    position: `1.${index + 1}`,
    order: (index + 1) * 10,
    parent: "root",
  }));
  const entries: MdkEntry[] = [
    { id: "root", path: "", position: "1", order: 1 },
    ...aliases,
    { id: "last", path: "", position: "2", order: 2 },
  ];
  const moved = moveOutlineNode(entries, "n5000", "root", "n1");
  assert.deepEqual(changedOutlineNodes(entries, moved), [
    { id: "n5000", parent: "root", order: 5 },
  ]);
  assert.strictEqual(moved.at(-1), entries.at(-1));
  assert.equal(moved[1].documentId, "shared");
  const noGap = moveOutlineNode(entries, "n5000", null, "last");
  assert.deepEqual(changedOutlineNodes(entries, noGap), [
    { id: "root", parent: null, order: 1024 },
    { id: "n5000", parent: null, order: 2048 },
    { id: "last", parent: null, order: 3072 },
  ]);
});
