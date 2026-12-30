import type { AnonymousBoardRequiredError, EditPartialError } from '../bbs/session';

/**
 * Pure, runtime-leaf error guards decoupled from `src/bbs/session.ts` so UI callers
 * (e.g. `PostComposerModal`) can classify BBS errors without pulling `bbs-core` into
 * their static import graph.
 */
export function isEditPartialError(err: unknown): err is EditPartialError {
  if (!(err instanceof Error) || err.name !== 'EditPartialError') {
    return false;
  }
  const candidate = err as Partial<EditPartialError>;
  return typeof candidate.bodyUpdated === 'boolean' && typeof candidate.titleUpdated === 'boolean';
}

export function isAnonymousRequiredError(err: unknown): err is AnonymousBoardRequiredError {
  return err instanceof Error && err.name === 'AnonymousBoardRequiredError';
}
