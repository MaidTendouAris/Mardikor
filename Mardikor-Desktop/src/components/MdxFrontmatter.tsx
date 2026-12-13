import { useMemo, useState, type ReactNode } from "react";
import { ChevronRight, Code2, List } from "lucide-react";
import { t } from "../../shared/i18n";
import { mdxProperties, type PropertyValue } from "../services/mdx-properties";

function propertyValue(value: PropertyValue): ReactNode {
  if (value instanceof Map) {
    if (!value.size) return "{}";
    return (
      <dl className="mdx-properties">
        {Array.from(value, ([key, item]) => (
          <div key={key}>
            <dt>{key}</dt>
            <dd>{propertyValue(item)}</dd>
          </div>
        ))}
      </dl>
    );
  }
  if (Array.isArray(value)) {
    if (!value.length) return "[]";
    return (
      <div className="mdx-property-values">
        {value.map((item, i) => (
          <div key={i} className="mdx-property-chip">
            {propertyValue(item)}
          </div>
        ))}
      </div>
    );
  }
  return typeof value === "string" ? (
    value || '""'
  ) : (
    <span className="mdx-property-literal">{String(value)}</span>
  );
}

function brief(value: PropertyValue | undefined): string[] {
  return (Array.isArray(value) ? value : [value])
    .filter((item) => typeof item === "string" || typeof item === "number")
    .map(String)
    .filter(Boolean);
}

export function MdxFrontmatter({ source }: { source: string }) {
  const properties = useMemo(() => mdxProperties(source), [source]);
  const [raw, setRaw] = useState(false);
  const station = properties?.get("station");
  const info = [
    properties?.get("author"),
    station instanceof Map ? station.get("code") : station,
    properties?.get("date"),
  ];
  return (
    <details className="mdx-frontmatter">
      <summary>
        <span className="mdx-property-label">
          <ChevronRight size={14} aria-hidden />
          {t("文档属性")}
        </span>
        <span className="mdx-property-format">YAML</span>
        <span className="mdx-property-summary">
          {brief(properties?.get("tags"))
            .slice(0, 3)
            .map((tag, i) => (
              <span key={i} className="mdx-property-chip">
                {tag}
              </span>
            ))}
          {info.map((item, i) => {
            const text = brief(item).join("、");
            return (
              text && (
                <span key={i} className="mdx-property-info" title={text}>
                  {text}
                </span>
              )
            );
          })}
        </span>
      </summary>
      {properties && (
        <button type="button" className="mdx-property-toggle" onClick={() => setRaw(!raw)}>
          {raw ? <List size={14} aria-hidden /> : <Code2 size={14} aria-hidden />}
          {raw ? t("属性视图") : t("原始 YAML")}
        </button>
      )}
      {!properties || raw ? <pre>{source}</pre> : propertyValue(properties)}
    </details>
  );
}
