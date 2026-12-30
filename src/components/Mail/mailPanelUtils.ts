const MAIL_DRAFT_KEY_PREFIX = 'minptt_mail_draft_';

export interface MailDraft {
  to: string;
  subject: string;
  body: string;
}

export function getMailDraftKey(owner: string): string {
  return `${MAIL_DRAFT_KEY_PREFIX}${owner}`;
}

export function isNonEmptyMailDraft(draft: MailDraft | null | undefined): draft is MailDraft {
  return Boolean(draft && (draft.to.trim() || draft.subject.trim() || draft.body.trim()));
}

export function readMailDraft(owner: string): MailDraft | null {
  try {
    const raw = window.localStorage.getItem(getMailDraftKey(owner));
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<MailDraft> | null;
    if (!parsed || typeof parsed !== 'object') return null;
    const draft: MailDraft = {
      to: typeof parsed.to === 'string' ? parsed.to : '',
      subject: typeof parsed.subject === 'string' ? parsed.subject : '',
      body: typeof parsed.body === 'string' ? parsed.body : '',
    };
    return isNonEmptyMailDraft(draft) ? draft : null;
  } catch {
    return null;
  }
}

export function writeMailDraft(owner: string, draft: MailDraft): void {
  try {
    if (!isNonEmptyMailDraft(draft)) {
      window.localStorage.removeItem(getMailDraftKey(owner));
      return;
    }
    window.localStorage.setItem(getMailDraftKey(owner), JSON.stringify(draft));
  } catch {
    // ignore storage quota / private-mode errors
  }
}

export function clearMailDraft(owner: string): void {
  try {
    window.localStorage.removeItem(getMailDraftKey(owner));
  } catch {
    // ignore storage errors
  }
}
