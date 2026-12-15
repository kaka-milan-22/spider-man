import { escapeHtml } from './display';

// Only application-defined labels and normalized error codes belong in public snapshots.
export interface SourceIssue {
  source: string;
  reason: string;
  attempt?: number;
  elapsedMs?: number;
  timeoutMs?: number;
  httpStatus?: number | null;
  retryAfter?: string | null;
  missingSymbols?: string[];
  seriesIssues?: Record<string, string>;
}

export interface BriefDiagnostics {
  traceId: string;
  issues: SourceIssue[];
}

export function requestFailure(error: unknown): string {
  if (error instanceof Error && /timeout|abort/i.test(error.name)) return '请求超时';
  if (error instanceof SyntaxError) return 'invalid_json';
  const cause = error instanceof Error ? error.cause : null;
  const code = cause && typeof cause === 'object' && 'code' in cause ? cause.code : null;
  if (typeof code === 'string' && /^(ENOTFOUND|EAI_AGAIN|ECONNRESET|ECONNREFUSED|ETIMEDOUT|EHOSTUNREACH)$/.test(code)) {
    return code;
  }
  return '请求失败';
}

export function renderDiagnostics(diagnostics?: BriefDiagnostics): string {
  if (!diagnostics?.issues.length) return '';
  const rows = diagnostics.issues.map(issue => {
    const details = [
      issue.attempt && '第 ' + issue.attempt + ' 次',
      issue.httpStatus === null ? '未收到 response headers' : issue.httpStatus && 'HTTP ' + issue.httpStatus,
      issue.reason,
      issue.elapsedMs !== undefined && '耗时 ' + issue.elapsedMs + ' ms',
      issue.timeoutMs && 'timeout ' + issue.timeoutMs + ' ms',
      issue.retryAfter && 'Retry-After ' + issue.retryAfter,
      issue.seriesIssues ? Object.entries(issue.seriesIssues).map(([s, why]) => s + ' ' + why).join('、')
        : issue.missingSymbols?.join('、'),
    ].filter(Boolean).join(' · ');
    return '<li><strong>' + escapeHtml(issue.source) + '</strong><br>' + escapeHtml(details) + '</li>';
  });
  return '<details class="diagnostics"><summary>数据缺失与重试记录 · ' + escapeHtml(diagnostics.traceId)
    + '</summary><ul>' + rows.join('') + '</ul></details>';
}
