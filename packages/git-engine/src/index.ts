export {
  GitEngineError,
  InvalidDocumentPathError,
  PathCollisionError,
  ConflictError,
  DocumentNotFoundError,
} from './errors.js';
export { validateDocumentPath } from './path.js';
export {
  GitDocumentStore,
  type GitAuthor,
  type GitDocumentSnapshot,
  type GitWriteResult,
  type GitHistoryEntry,
  type GitDocumentStoreOptions,
} from './store.js';
