export interface DocumentDraft {
  userId: string;
  workspaceId: string;
  documentId: string;
  content: string;
  baseBlob: string | null;
  savedAt: string;
}

const DRAFT_PREFIX = 'didadi_draft:';

export function getDraftKey(userId: string, workspaceId: string, documentId: string): string {
  return `${DRAFT_PREFIX}${userId}:${workspaceId}:${documentId}`;
}

export function saveDraft(
  userId: string,
  workspaceId: string,
  documentId: string,
  content: string,
  baseBlob: string | null,
): void {
  try {
    const draft: DocumentDraft = {
      userId,
      workspaceId,
      documentId,
      content,
      baseBlob,
      savedAt: new Date().toISOString(),
    };
    localStorage.setItem(getDraftKey(userId, workspaceId, documentId), JSON.stringify(draft));
  } catch (err) {
    console.error('Failed to save draft to localStorage', err);
  }
}

export function loadDraft(
  userId: string,
  workspaceId: string,
  documentId: string,
): DocumentDraft | null {
  try {
    const raw = localStorage.getItem(getDraftKey(userId, workspaceId, documentId));
    if (!raw) return null;
    return JSON.parse(raw) as DocumentDraft;
  } catch {
    return null;
  }
}

export function clearDraft(
  userId: string,
  workspaceId: string,
  documentId: string,
): void {
  try {
    localStorage.removeItem(getDraftKey(userId, workspaceId, documentId));
  } catch (err) {
    console.error('Failed to clear draft from localStorage', err);
  }
}

export function clearAllDrafts(): void {
  try {
    const keysToRemove: string[] = [];
    for (let i = 0; i < localStorage.length; i++) {
      const key = localStorage.key(i);
      if (key && key.startsWith(DRAFT_PREFIX)) {
        keysToRemove.push(key);
      }
    }
    for (const key of keysToRemove) {
      localStorage.removeItem(key);
    }
  } catch (err) {
    console.error('Failed to clear all drafts from localStorage', err);
  }
}

export function listDraftsForWorkspace(
  userId: string,
  workspaceId: string,
): DocumentDraft[] {
  const drafts: DocumentDraft[] = [];
  try {
    const prefix = `${DRAFT_PREFIX}${userId}:${workspaceId}:`;
    for (let i = 0; i < localStorage.length; i++) {
      const key = localStorage.key(i);
      if (key && key.startsWith(prefix)) {
        const item = localStorage.getItem(key);
        if (item) {
          try {
            drafts.push(JSON.parse(item) as DocumentDraft);
          } catch {
            // Ignore malformed entry
          }
        }
      }
    }
  } catch {
    // Ignore storage access error
  }
  return drafts;
}

