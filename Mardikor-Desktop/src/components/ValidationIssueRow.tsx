import { TriangleAlert } from "lucide-react";
import { t } from "../../shared/i18n";
import type { ValidationIssue } from "../../shared/mdk";

export function ValidationIssueRow({
  issue,
  fallback,
  onOpen,
}: {
  issue: ValidationIssue;
  fallback: string;
  onOpen?: (issue: ValidationIssue) => void;
}) {
  const path = issue.location?.path ?? issue.path;
  return (
    <div className={`issue ${issue.severity}`}>
      <TriangleAlert size={18} />
      <div>
        <strong>
          {path && onOpen ? (
            <button
              className="text-button issue-file"
              onClick={() => onOpen(issue)}
              title={issue.location ? t("跳转到第 {0} 行，第 {1} 列", issue.location.line, issue.location.column) : t("打开 {0}", path)}
            >
              {path}
            </button>
          ) : (
            (path ?? fallback)
          )}
          {issue.location && <small className="issue-position">L{issue.location.line}:{issue.location.column}</small>}
          {issue.path && path !== issue.path && <span>{issue.path}</span>}
          <code>{issue.code}</code>
        </strong>
        <p>{issue.message}</p>
      </div>
    </div>
  );
}
