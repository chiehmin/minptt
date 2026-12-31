export const GITHUB_REPO_URL = 'https://github.com/chiehmin/minptt';
export const PRIVACY_POLICY_URL = 'https://cmwang.dev/minptt/privacy.html';
export const TERMS_OF_USE_URL = 'https://cmwang.dev/minptt/terms.html';
export const SUPPORT_URL = 'https://cmwang.dev/minptt/support.html';
export const FEEDBACK_FORM_URL =
  'https://docs.google.com/forms/d/e/1FAIpQLSeYLBa59Gf0vCvptWSo6XBpfRJ1nsZv5D1HM3GBMKbf9MrV-g/viewform';
export const MODERATION_REPORT_EMAIL = 'chiehmin18@gmail.com';

export type ReportReasonId =
  | 'spam'
  | 'harassment'
  | 'nsfw_violence'
  | 'csae'
  | 'rule_violation';

export interface ReportReasonOption {
  id: ReportReasonId;
  label: string;
  desc: string;
}

export const REPORT_REASON_OPTIONS: readonly ReportReasonOption[] = [
  {
    id: 'spam',
    label: '垃圾廣告或商業洗版',
    desc: '重複廣告、詐騙連結或惡意洗版內容',
  },
  {
    id: 'harassment',
    label: '騷擾、霸凌或仇恨言論',
    desc: '人身攻擊、威脅恐嚇、歧視或惡意騷擾',
  },
  {
    id: 'nsfw_violence',
    label: '暴力、血腥或未標示成人內容',
    desc: '未妥善分級的限制級、血腥或令人不適內容',
  },
  {
    id: 'csae',
    label: '兒少性剝削或兒少不當內容（CSAE / CSAM）',
    desc: '任何涉及未成年人性虐待、剝削、誘拐或不雅素材',
  },
  {
    id: 'rule_violation',
    label: '違法或違反 PTT 站規／看板規範',
    desc: '侵權、個資外洩、違法資訊或其他違規事項',
  },
] as const;

export interface ReportContentTarget {
  kind: 'article' | 'push' | 'mail';
  board: string;
  articleId: string;
  aid?: string;
  title: string;
  authorId?: string;
  floor?: number;
  snippet?: string;
  url?: string;
}

function buildReportContentParts(
  target: ReportContentTarget,
  reasonLabel: string,
): { subject: string; body: string } {
  const kindLabel = target.kind === 'push' ? '推文' : target.kind === 'mail' ? '站內信' : '文章';
  const scopeLabel = target.kind === 'mail' ? '站內信' : target.board;
  const subject = `[MinPtt 不當內容回報] [${scopeLabel}] ${kindLabel}檢舉`;
  const lines = [
    `檢舉類型：${kindLabel}`,
    `回報原因：${reasonLabel}`,
    target.kind === 'mail' ? null : `看板：${target.board}`,
    `標題：${target.title}`,
    target.kind === 'mail'
      ? `信件編號：${target.articleId}`
      : target.aid
        ? `文章代碼：${target.aid}`
        : `文章 ID：${target.articleId}`,
    target.authorId ? `帳號：${target.authorId}` : null,
    target.kind === 'push' && target.floor ? `樓層：#${target.floor}` : null,
    target.snippet ? `節錄內容：${target.snippet.slice(0, 140)}` : null,
    target.url ? `原文網址：${target.url}` : null,
    '',
    '補充說明（選填）：',
  ].filter((line): line is string => line !== null);

  return { subject, body: lines.join('\n') };
}

export function buildReportCopyText(target: ReportContentTarget, reasonLabel: string): string {
  const { subject, body } = buildReportContentParts(target, reasonLabel);
  return [`收件信箱：${MODERATION_REPORT_EMAIL}`, `主旨：${subject}`, '', body].join('\n');
}

export function buildReportMailtoUrl(
  target: ReportContentTarget,
  reasonLabel: string,
): string {
  const { subject, body } = buildReportContentParts(target, reasonLabel);
  return `mailto:${MODERATION_REPORT_EMAIL}?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(body)}`;
}
