import { z } from 'zod';

// --- Primitives ---

export const MemberKindSchema = z.enum(['human', 'agent']);
export type MemberKind = z.infer<typeof MemberKindSchema>;

export const WorkspaceRoleSchema = z.enum(['owner', 'admin', 'member', 'guest']);
export type WorkspaceRole = z.infer<typeof WorkspaceRoleSchema>;

export const RoomKindSchema = z.enum(['channel', 'group', 'dm']);
export type RoomKind = z.infer<typeof RoomKindSchema>;

export const GrantScopeSchema = z.enum(['room', 'document', 'repository']);
export type GrantScope = z.infer<typeof GrantScopeSchema>;

export const GrantActionSchema = z.enum(['read', 'propose', 'write', 'reply']);
export type GrantAction = z.infer<typeof GrantActionSchema>;

export const TaskStatusSchema = z.enum([
  'queued',
  'running',
  'completed',
  'failed',
  'cancelled',
]);
export type TaskStatus = z.infer<typeof TaskStatusSchema>;

export const ProposalStatusSchema = z.enum(['open', 'accepted', 'rejected']);
export type ProposalStatus = z.infer<typeof ProposalStatusSchema>;

export const CommentStatusSchema = z.enum(['open', 'resolved', 'outdated']);
export type CommentStatus = z.infer<typeof CommentStatusSchema>;

// --- Auth & Users ---

export const RegisterInputSchema = z.object({
  email: z.string().email().max(254),
  displayName: z.string().trim().min(1).max(80),
  password: z.string().min(8).max(128),
});
export type RegisterInput = z.infer<typeof RegisterInputSchema>;

export const LoginInputSchema = z.object({
  email: z.string().email(),
  password: z.string().min(1),
});
export type LoginInput = z.infer<typeof LoginInputSchema>;

export const UserSchema = z.object({
  id: z.string().uuid(),
  email: z.string().email(),
  displayName: z.string(),
  createdAt: z.string().datetime(),
});
export type User = z.infer<typeof UserSchema>;

// --- Workspaces & Members ---

export const CreateWorkspaceInputSchema = z.object({
  name: z.string().trim().min(1).max(80),
  slug: z
    .string()
    .trim()
    .min(2)
    .max(48)
    .regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/, 'slug must be lowercase alphanumeric with hyphens'),
});
export type CreateWorkspaceInput = z.infer<typeof CreateWorkspaceInputSchema>;

export const WorkspaceSchema = z.object({
  id: z.string().uuid(),
  name: z.string(),
  slug: z.string(),
  createdAt: z.string().datetime(),
});
export type Workspace = z.infer<typeof WorkspaceSchema>;

export const WorkspaceMemberSchema = z.object({
  id: z.string().uuid(),
  workspaceId: z.string().uuid(),
  kind: MemberKindSchema,
  userId: z.string().uuid().nullable(),
  agentId: z.string().uuid().nullable(),
  displayName: z.string(),
  role: WorkspaceRoleSchema,
  capabilities: z.array(z.string()),
  online: z.boolean(),
  joinedAt: z.string().datetime(),
});
export type WorkspaceMember = z.infer<typeof WorkspaceMemberSchema>;

// --- Rooms & Messages ---

export const CreateRoomInputSchema = z.object({
  name: z.string().trim().min(1).max(80),
  kind: RoomKindSchema.default('channel'),
  topic: z.string().max(300).optional(),
});
export type CreateRoomInput = z.infer<typeof CreateRoomInputSchema>;

export const RoomSchema = z.object({
  id: z.string().uuid(),
  workspaceId: z.string().uuid(),
  name: z.string(),
  kind: RoomKindSchema,
  topic: z.string().nullable(),
  createdAt: z.string().datetime(),
});
export type Room = z.infer<typeof RoomSchema>;

export const MaterializedDocumentLinkSchema = z.object({
  documentId: z.string().uuid(),
  path: z.string(),
  title: z.string().optional(),
});
export type MaterializedDocumentLink = z.infer<typeof MaterializedDocumentLinkSchema>;

export const AttachmentSchema = z.object({
  id: z.string().uuid(),
  workspaceId: z.string().uuid(),
  uploadedBy: z.string().uuid(),
  filename: z.string().trim().min(1).max(255),
  contentType: z.string().trim().min(1).max(128),
  byteSize: z.number().int().nonnegative().max(5 * 1024 * 1024),
  sha256: z.string().length(64),
  createdAt: z.string().datetime(),
});
export type Attachment = z.infer<typeof AttachmentSchema>;

export const UploadAttachmentInputSchema = z.object({
  filename: z.string().trim().min(1).max(255),
  contentType: z.string().trim().min(1).max(128).default('application/octet-stream'),
  contentBase64: z.string().min(1),
});
export type UploadAttachmentInput = z.infer<typeof UploadAttachmentInputSchema>;

export const MessageMetadataSchema = z.object({
  documentReceipt: z
    .object({
      documentId: z.string().uuid(),
      path: z.string(),
      commitSha: z.string().length(40),
      blobSha: z.string().length(40),
    })
    .optional(),
  taskId: z.string().uuid().optional(),
  proposalId: z.string().uuid().optional(),
  materializedDocument: MaterializedDocumentLinkSchema.optional(),
  materializedDocuments: z.array(MaterializedDocumentLinkSchema).optional(),
  attachments: z.array(AttachmentSchema).optional(),
});
export type MessageMetadata = z.infer<typeof MessageMetadataSchema>;

export const SendMessageInputSchema = z.object({
  body: z.string().min(1).max(16000),
  threadRootId: z.string().uuid().nullable().optional(),
  replyToMessageId: z.string().uuid().nullable().optional(),
  mentions: z.array(z.string().uuid()).default([]),
  attachments: z.array(AttachmentSchema).optional(),
  idempotencyKey: z.string().min(1).max(128).optional(),
});
export type SendMessageInput = z.infer<typeof SendMessageInputSchema>;

export const MessageSchema = z.object({
  id: z.string().uuid(),
  workspaceId: z.string().uuid(),
  roomId: z.string().uuid(),
  threadRootId: z.string().uuid().nullable(),
  replyToMessageId: z.string().uuid().nullable().optional(),
  senderKind: MemberKindSchema,
  senderId: z.string().uuid(),
  senderName: z.string(),
  body: z.string(),
  mentions: z.array(z.string().uuid()),
  metadata: MessageMetadataSchema.nullable(),
  createdAt: z.string().datetime(),
});
export type Message = z.infer<typeof MessageSchema>;

export const MarkRoomReadInputSchema = z.object({
  messageId: z.string().uuid().optional(),
});
export type MarkRoomReadInput = z.infer<typeof MarkRoomReadInputSchema>;

export const RoomReadMarkerSchema = z.object({
  workspaceId: z.string().uuid(),
  roomId: z.string().uuid(),
  userId: z.string().uuid(),
  lastReadMessageId: z.string().uuid().nullable(),
  unreadCount: z.number().int().nonnegative().default(0),
  updatedAt: z.string().datetime(),
});
export type RoomReadMarker = z.infer<typeof RoomReadMarkerSchema>;

export const RoomUnreadSummarySchema = z.object({
  roomId: z.string().uuid(),
  unreadCount: z.number().int().nonnegative(),
  lastReadMessageId: z.string().uuid().nullable(),
});
export type RoomUnreadSummary = z.infer<typeof RoomUnreadSummarySchema>;

// --- Documents & Proposals ---

export const CreateDocumentInputSchema = z.object({
  path: z.string().min(1).max(240),
  content: z.string().max(262144).default(''),
  roomId: z.string().uuid().nullable().optional(),
  sourceMessageId: z.string().uuid().nullable().optional(),
  operationId: z.string().min(1).max(128),
});
export type CreateDocumentInput = z.infer<typeof CreateDocumentInputSchema>;

export const CreateDocumentFromMessagesInputSchema = z.object({
  path: z.string().min(1).max(240),
  roomId: z.string().uuid(),
  messageIds: z.array(z.string().uuid()).min(1).max(20),
  operationId: z.string().min(1).max(128),
});
export type CreateDocumentFromMessagesInput = z.infer<typeof CreateDocumentFromMessagesInputSchema>;

export const SaveDocumentInputSchema = z.object({
  content: z.string().max(262144),
  baseBlob: z.string().length(40).nullable(),
  operationId: z.string().min(1).max(128),
  roomId: z.string().uuid().nullable().optional(),
  message: z.string().max(200).optional(),
});
export type SaveDocumentInput = z.infer<typeof SaveDocumentInputSchema>;

export const MoveDocumentInputSchema = z.object({
  newPath: z.string().min(1).max(240),
  baseBlob: z.string().length(40),
  operationId: z.string().min(1).max(128),
});
export type MoveDocumentInput = z.infer<typeof MoveDocumentInputSchema>;

export const DocumentSummarySchema = z.object({
  id: z.string().uuid(),
  workspaceId: z.string().uuid(),
  roomId: z.string().uuid().nullable(),
  path: z.string(),
  headCommit: z.string().length(40),
  headBlob: z.string().length(40),
  sourceMessageId: z.string().uuid().nullable(),
  updatedAt: z.string().datetime(),
});
export type DocumentSummary = z.infer<typeof DocumentSummarySchema>;

export const DocumentSnapshotSchema = DocumentSummarySchema.extend({
  content: z.string(),
});
export type DocumentSnapshot = z.infer<typeof DocumentSnapshotSchema>;

export const DocumentRevisionSchema = z.object({
  commitSha: z.string().length(40),
  blobSha: z.string().length(40),
  path: z.string(),
  authorName: z.string(),
  subject: z.string(),
  committedAt: z.string().datetime(),
});
export type DocumentRevision = z.infer<typeof DocumentRevisionSchema>;

export const CreateProposalInputSchema = z.object({
  documentId: z.string().uuid(),
  baseBlob: z.string().length(40),
  proposedContent: z.string().max(262144),
  summary: z.string().trim().min(1).max(240),
  taskId: z.string().uuid().nullable().optional(),
});
export type CreateProposalInput = z.infer<typeof CreateProposalInputSchema>;

export const DocumentProposalSchema = z.object({
  id: z.string().uuid(),
  workspaceId: z.string().uuid(),
  documentId: z.string().uuid(),
  documentPath: z.string(),
  authorKind: MemberKindSchema,
  authorId: z.string().uuid(),
  authorName: z.string(),
  taskId: z.string().uuid().nullable(),
  baseBlob: z.string().length(40),
  proposedContent: z.string(),
  diff: z.string(),
  summary: z.string(),
  status: ProposalStatusSchema,
  reviewedBy: z.string().uuid().nullable(),
  mergedCommit: z.string().length(40).nullable(),
  createdAt: z.string().datetime(),
  updatedAt: z.string().datetime(),
});
export type DocumentProposal = z.infer<typeof DocumentProposalSchema>;

export const CreateDocumentCommentInputSchema = z.object({
  body: z.string().trim().min(1).max(8000),
  parentCommentId: z.string().uuid().nullable().optional(),
  proposalId: z.string().uuid().nullable().optional(),
  commitSha: z.string().length(40).optional(),
  lineStart: z.number().int().positive().nullable().optional(),
  lineEnd: z.number().int().positive().nullable().optional(),
  quoteText: z.string().max(1000).nullable().optional(),
  mentions: z.array(z.string().uuid()).default([]),
});
export type CreateDocumentCommentInput = z.infer<typeof CreateDocumentCommentInputSchema>;

export const UpdateDocumentCommentInputSchema = z.object({
  status: z.enum(['open', 'resolved']),
});
export type UpdateDocumentCommentInput = z.infer<typeof UpdateDocumentCommentInputSchema>;

export const DocumentCommentSchema = z.object({
  id: z.string().uuid(),
  workspaceId: z.string().uuid(),
  documentId: z.string().uuid(),
  parentCommentId: z.string().uuid().nullable(),
  proposalId: z.string().uuid().nullable(),
  authorKind: MemberKindSchema,
  authorId: z.string().uuid(),
  authorName: z.string(),
  body: z.string(),
  commitSha: z.string().length(40),
  blobSha: z.string().length(40),
  lineStart: z.number().int().positive().nullable(),
  lineEnd: z.number().int().positive().nullable(),
  quoteText: z.string().nullable(),
  status: CommentStatusSchema,
  resolvedBy: z.string().uuid().nullable(),
  createdAt: z.string().datetime(),
  updatedAt: z.string().datetime(),
});
export type DocumentComment = z.infer<typeof DocumentCommentSchema>;

// --- Agents, Grants & Tasks ---

export const RegisterAgentInputSchema = z.object({
  name: z.string().trim().min(1).max(80),
  description: z.string().max(400).default(''),
  capabilities: z.array(z.string().trim().min(1).max(64)).max(32).default([]),
});
export type RegisterAgentInput = z.infer<typeof RegisterAgentInputSchema>;

export const AgentSchema = z.object({
  id: z.string().uuid(),
  workspaceId: z.string().uuid(),
  name: z.string(),
  description: z.string(),
  capabilities: z.array(z.string()),
  online: z.boolean(),
  lastSeenAt: z.string().datetime().nullable(),
  revokedAt: z.string().datetime().nullable(),
  createdAt: z.string().datetime(),
});
export type Agent = z.infer<typeof AgentSchema>;

export const CreateGrantInputSchema = z.object({
  agentId: z.string().uuid(),
  scope: GrantScopeSchema,
  resource: z.string().trim().min(1).max(240),
  actions: z.array(GrantActionSchema).min(1),
  expiresAt: z.string().datetime().nullable().optional(),
});
export type CreateGrantInput = z.infer<typeof CreateGrantInputSchema>;

export const GrantSchema = z.object({
  id: z.string().uuid(),
  workspaceId: z.string().uuid(),
  agentId: z.string().uuid(),
  scope: GrantScopeSchema,
  resource: z.string(),
  actions: z.array(GrantActionSchema),
  issuedBy: z.string().uuid(),
  expiresAt: z.string().datetime().nullable(),
  revokedAt: z.string().datetime().nullable(),
  createdAt: z.string().datetime(),
});
export type Grant = z.infer<typeof GrantSchema>;

// --- External Git Repositories ---

export const CreateGitRepoBindingSchema = z.object({
  name: z.string().trim().min(1).max(80),
  remoteUrl: z.string().trim().url(),
  provider: z.enum(['github', 'gitlab', 'generic']).default('generic'),
  defaultBranch: z.string().trim().min(1).max(100).default('main'),
  authType: z.enum(['none', 'pat', 'oauth']).default('none'),
  secretToken: z.string().min(1).max(500).optional(),
});
export type CreateGitRepoBinding = z.infer<typeof CreateGitRepoBindingSchema>;

export const GitRepoBindingSchema = z.object({
  id: z.string().uuid(),
  workspaceId: z.string().uuid(),
  name: z.string(),
  remoteUrl: z.string().url(),
  provider: z.enum(['github', 'gitlab', 'generic']),
  defaultBranch: z.string(),
  authType: z.enum(['none', 'pat', 'oauth']),
  hasSecret: z.boolean(),
  createdBy: z.string().uuid(),
  createdAt: z.string().datetime(),
  updatedAt: z.string().datetime(),
});
export type GitRepoBinding = z.infer<typeof GitRepoBindingSchema>;

export const ResolveCitationInputSchema = z.object({
  commitSha: z.string().length(40),
  path: z.string().min(1).max(240),
  lineStart: z.coerce.number().int().positive().default(1),
  lineEnd: z.coerce.number().int().positive().optional(),
});
export type ResolveCitationInput = z.infer<typeof ResolveCitationInputSchema>;

export const CodeCitationSchema = z.object({
  repoId: z.string().uuid(),
  repoName: z.string(),
  commitSha: z.string().length(40),
  path: z.string(),
  lineStart: z.number().int().positive(),
  lineEnd: z.number().int().positive(),
  totalLines: z.number().int().nonnegative(),
  content: z.string(),
  snippet: z.string(),
  permalink: z.string(),
});
export type CodeCitation = z.infer<typeof CodeCitationSchema>;

export const AgentRepoFileSchema = z.object({
  repoId: z.string().uuid(),
  path: z.string().min(1),
  commitSha: z.string().length(40),
  blobSha: z.string().length(40),
  content: z.string(),
});
export type AgentRepoFile = z.infer<typeof AgentRepoFileSchema>;

export const RepoFileChangeSchema = z.object({
  path: z.string().min(1).max(240),
  content: z.string().max(500_000),
});
export type RepoFileChange = z.infer<typeof RepoFileChangeSchema>;

export const CreateRepoProposalInputSchema = z.object({
  branchName: z.string().trim().min(1).max(100),
  targetBranch: z.string().trim().min(1).max(100).default('main'),
  title: z.string().trim().min(1).max(200),
  summary: z.string().trim().max(4000),
  changes: z.array(RepoFileChangeSchema).min(1).max(50),
});
export type CreateRepoProposalInput = z.infer<typeof CreateRepoProposalInputSchema>;

export const RepoProposalStatusSchema = z.enum(['open', 'accepted', 'rejected']);
export type RepoProposalStatus = z.infer<typeof RepoProposalStatusSchema>;

export const RepoProposalSchema = z.object({
  id: z.string().uuid(),
  workspaceId: z.string().uuid(),
  repoId: z.string().uuid(),
  authorKind: MemberKindSchema,
  authorId: z.string().uuid(),
  authorName: z.string(),
  branchName: z.string(),
  targetBranch: z.string(),
  title: z.string(),
  summary: z.string(),
  changes: z.array(RepoFileChangeSchema),
  status: RepoProposalStatusSchema,
  reviewedBy: z.string().uuid().nullable(),
  reviewNote: z.string().nullable().optional(),
  createdAt: z.string().datetime(),
  updatedAt: z.string().datetime(),
});
export type RepoProposal = z.infer<typeof RepoProposalSchema>;

export const ReviewRepoProposalInputSchema = z.object({
  decision: z.enum(['accept', 'reject']),
  note: z.string().trim().max(1000).optional(),
});
export type ReviewRepoProposalInput = z.infer<typeof ReviewRepoProposalInputSchema>;

export const TaskOutcomeSchema = z.object({
  summary: z.string().max(4000),
  proposalId: z.string().uuid().optional(),
  documentId: z.string().uuid().optional(),
  commitSha: z.string().length(40).optional(),
});
export type TaskOutcome = z.infer<typeof TaskOutcomeSchema>;

export const TaskSchema = z.object({
  id: z.string().uuid(),
  workspaceId: z.string().uuid(),
  roomId: z.string().uuid(),
  threadRootId: z.string().uuid().nullable(),
  sourceMessageId: z.string().uuid(),
  agentId: z.string().uuid(),
  requestedBy: z.string().uuid(),
  instruction: z.string(),
  status: TaskStatusSchema,
  attempts: z.number().int().nonnegative(),
  maxAttempts: z.number().int().positive(),
  progressMessage: z.string().nullable(),
  progressPercent: z.number().int().min(0).max(100).nullable(),
  outcome: TaskOutcomeSchema.nullable(),
  lastError: z.string().nullable(),
  createdAt: z.string().datetime(),
  updatedAt: z.string().datetime(),
});
export type Task = z.infer<typeof TaskSchema>;

export const ClaimedTaskSchema = z.object({
  task: TaskSchema,
  leaseToken: z.string(),
  leaseExpiresAt: z.string().datetime(),
});
export type ClaimedTask = z.infer<typeof ClaimedTaskSchema>;

export const ReportTaskProgressInputSchema = z.object({
  leaseToken: z.string().min(1),
  message: z.string().trim().min(1).max(500),
  percent: z.number().int().min(0).max(100).nullable().optional(),
});
export type ReportTaskProgressInput = z.infer<typeof ReportTaskProgressInputSchema>;

export const CompleteTaskInputSchema = z.object({
  leaseToken: z.string().min(1),
  replyBody: z.string().min(1).max(16000),
  outcome: TaskOutcomeSchema,
});
export type CompleteTaskInput = z.infer<typeof CompleteTaskInputSchema>;

export const FailTaskInputSchema = z.object({
  leaseToken: z.string().min(1),
  reason: z.string().trim().min(1).max(500),
  retryable: z.boolean().default(false),
});
export type FailTaskInput = z.infer<typeof FailTaskInputSchema>;

// --- Audit Log ---

export const AuditEventSchema = z.object({
  id: z.string().uuid(),
  workspaceId: z.string().uuid(),
  actorKind: MemberKindSchema,
  actorId: z.string().uuid(),
  action: z.string(),
  targetType: z.string(),
  targetId: z.string(),
  details: z.record(z.unknown()),
  createdAt: z.string().datetime(),
});
export type AuditEvent = z.infer<typeof AuditEventSchema>;

export const AuditQuerySchema = z.object({
  action: z.string().trim().min(1).optional(),
  actorKind: MemberKindSchema.optional(),
  limit: z.coerce.number().int().min(1).max(200).default(50),
});
export type AuditQuery = z.infer<typeof AuditQuerySchema>;


// --- Realtime WebSocket Events ---

export const RealtimeEventSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('message.created'), workspaceId: z.string().uuid(), message: MessageSchema }),
  z.object({ type: z.literal('document.updated'), workspaceId: z.string().uuid(), document: DocumentSummarySchema }),
  z.object({ type: z.literal('proposal.updated'), workspaceId: z.string().uuid(), proposal: DocumentProposalSchema }),
  z.object({ type: z.literal('comment.created'), workspaceId: z.string().uuid(), comment: DocumentCommentSchema }),
  z.object({ type: z.literal('comment.updated'), workspaceId: z.string().uuid(), comment: DocumentCommentSchema }),
  z.object({ type: z.literal('task.updated'), workspaceId: z.string().uuid(), task: TaskSchema }),
  z.object({ type: z.literal('agent.presence'), workspaceId: z.string().uuid(), agentId: z.string().uuid(), online: z.boolean() }),
  z.object({ type: z.literal('repo_proposal.created'), workspaceId: z.string().uuid(), proposal: RepoProposalSchema }),
  z.object({ type: z.literal('repo_proposal.reviewed'), workspaceId: z.string().uuid(), proposal: RepoProposalSchema }),
]);
export type RealtimeEvent = z.infer<typeof RealtimeEventSchema>;

// --- Search ---

export const SearchScopeSchema = z.enum(['all', 'messages', 'documents']);
export type SearchScope = z.infer<typeof SearchScopeSchema>;

export const SearchQuerySchema = z.object({
  q: z.string().trim().min(1).max(200),
  scope: SearchScopeSchema.default('all'),
  limit: z.coerce.number().int().min(1).max(100).default(20),
});
export type SearchQuery = z.infer<typeof SearchQuerySchema>;

export const MessageSearchResultSchema = z.object({
  type: z.literal('message'),
  roomId: z.string().uuid(),
  messageId: z.string().uuid(),
  threadRootId: z.string().uuid().nullable().optional(),
  senderName: z.string(),
  body: z.string(),
  snippet: z.string(),
  createdAt: z.string().datetime(),
});
export type MessageSearchResult = z.infer<typeof MessageSearchResultSchema>;

export const DocumentSearchResultSchema = z.object({
  type: z.literal('document'),
  documentId: z.string().uuid(),
  path: z.string(),
  commitSha: z.string(),
  lineNumber: z.number().int().positive().nullable(),
  snippet: z.string(),
  updatedAt: z.string().datetime(),
});
export type DocumentSearchResult = z.infer<typeof DocumentSearchResultSchema>;

export const SearchResultsSchema = z.object({
  query: z.string(),
  scope: SearchScopeSchema,
  total: z.number().int().nonnegative(),
  messages: z.array(MessageSearchResultSchema),
  documents: z.array(DocumentSearchResultSchema),
});
export type SearchResults = z.infer<typeof SearchResultsSchema>;

// --- Outbound Webhook Subscriptions ---

export const CreateWebhookSubscriptionInputSchema = z.object({
  url: z.string().trim().url(),
  description: z.string().trim().max(200).optional(),
  events: z.array(z.string().trim().min(1)).min(1).max(20),
  secret: z.string().trim().min(16).max(128).optional(),
});
export type CreateWebhookSubscriptionInput = z.infer<typeof CreateWebhookSubscriptionInputSchema>;

export const WebhookSubscriptionSchema = z.object({
  id: z.string().uuid(),
  workspaceId: z.string().uuid(),
  url: z.string().url(),
  description: z.string().nullable(),
  events: z.array(z.string()),
  hasSecret: z.boolean(),
  active: z.boolean(),
  createdBy: z.string().uuid(),
  createdAt: z.string().datetime(),
  updatedAt: z.string().datetime(),
});
export type WebhookSubscription = z.infer<typeof WebhookSubscriptionSchema>;

