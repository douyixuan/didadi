export class GitEngineError extends Error {
  readonly code: string;
  constructor(code: string, message: string) {
    super(message);
    this.name = 'GitEngineError';
    this.code = code;
  }
}

export class InvalidDocumentPathError extends GitEngineError {
  constructor(path: string, reason = 'Invalid document path') {
    super('INVALID_PATH', `${reason}: ${path}`);
    this.name = 'InvalidDocumentPathError';
  }
}

export class PathCollisionError extends GitEngineError {
  constructor(path: string) {
    super('PATH_COLLISION', `A document with a conflicting path or case already exists: ${path}`);
    this.name = 'PathCollisionError';
  }
}

export class ConflictError extends GitEngineError {
  readonly currentBlob: string | null;
  readonly conflictMarkdown?: string;

  constructor(message: string, currentBlob: string | null, conflictMarkdown?: string) {
    super('CONFLICT', message);
    this.name = 'ConflictError';
    this.currentBlob = currentBlob;
    this.conflictMarkdown = conflictMarkdown;
  }
}

export class DocumentNotFoundError extends GitEngineError {
  constructor(path: string) {
    super('NOT_FOUND', `Document not found: ${path}`);
    this.name = 'DocumentNotFoundError';
  }
}
