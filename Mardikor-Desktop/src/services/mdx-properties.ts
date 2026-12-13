import { isMap, isScalar, isSeq, parseDocument } from "yaml";

export type PropertyValue = string | number | boolean | null | PropertyValue[] | PropertyMap;
export type PropertyMap = Map<string, PropertyValue>;

// Read a bounded tree directly. Never expand aliases or hydrate objects from YAML keys.
export function mdxProperties(source: string): PropertyMap | undefined {
  if (source.length > 65536) return;
  try {
    const doc = parseDocument(source, { schema: "core", resolveKnownTags: false, merge: false });
    if (doc.errors.length || doc.warnings.length || !isMap(doc.contents)) return;
    let remaining = 512;
    function read(node: unknown, depth: number): PropertyValue {
      if (--remaining < 0 || depth > 8) throw Error("YAML limit");
      if (node == null) return null;
      if (isScalar(node)) {
        const v = node.value;
        if (v === null || typeof v === "string" || typeof v === "number" || typeof v === "boolean")
          return v;
      }
      if (isSeq(node)) return node.items.map((item) => read(item, depth + 1));
      if (isMap(node)) {
        const result: PropertyMap = new Map();
        for (const { key, value } of node.items) {
          if (!isScalar(key) || typeof key.value !== "string") throw Error("YAML key");
          result.set(key.value, read(value, depth + 1));
        }
        return result;
      }
      throw Error("YAML value");
    }
    const props = read(doc.contents, 0);
    if (props instanceof Map && props.size) return props;
  } catch {
    // Invalid or complex metadata is still available as verbatim source.
  }
}
