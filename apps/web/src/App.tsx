import { useEffect, useRef, useState } from 'react';
import {
  ArrowLeft,
  Bot,
  Check,
  Eye,
  FileText,
  FolderInput,
  GitCommitHorizontal,
  GitCompare,
  GitPullRequest,
  Hash,
  History,
  LogOut,
  Menu,
  MessageSquare,
  Paperclip,
  Pencil,
  Plus,
  Quote,
  Save,
  Search,
  Send,
  Shield,
  Webhook,
  X,
} from 'lucide-react';

import type {
  Agent,
  Attachment,
  DocumentComment,
  DocumentProposal,
  DocumentRevision,
  DocumentSnapshot,
  DocumentSummary,
  Message,
  Room,
  Task,
  User,
  Workspace,
} from '@didadi/protocol';
import {
  ApiError,
  api,
  connectRealtime,
  getStoredToken,
  isGuestMode,
  resetGuestState,
  setGuestMode,
  setStoredToken,
} from './api.js';
import { clearDraft, loadDraft, saveDraft, type DocumentDraft } from './drafts.js';
import { computeLineDiff, type DiffLine } from './diff.js';
import { SearchDialog } from './components/SearchDialog.js';
import { AuditLogDialog } from './components/AuditLogDialog.js';
import { WebhooksDialog } from './components/WebhooksDialog.js';


export function App() {
  const [user, setUser] = useState<User | null>(null);
  const [guest, setGuest] = useState<boolean>(() => isGuestMode());
  const [authMode, setAuthMode] = useState<'login' | 'register'>('register');
  const [email, setEmail] = useState('');
  const [displayName, setDisplayName] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null);

  const [workspaces, setWorkspaces] = useState<Workspace[]>([]);
  const [activeWs, setActiveWs] = useState<Workspace | null>(null);
  const [rooms, setRooms] = useState<Room[]>([]);
  const [activeRoom, setActiveRoom] = useState<Room | null>(null);
  const [messages, setMessages] = useState<Message[]>([]);
  const [documents, setDocuments] = useState<DocumentSummary[]>([]);
  const [activeDoc, setActiveDoc] = useState<DocumentSnapshot | null>(null);
  const [draft, setDraft] = useState('');
  const [history, setHistory] = useState<DocumentRevision[]>([]);
  const [proposals, setProposals] = useState<DocumentProposal[]>([]);
  const [comments, setComments] = useState<DocumentComment[]>([]);
  const [newComment, setNewComment] = useState('');
  const [commentLine, setCommentLine] = useState('');
  const [agents, setAgents] = useState<Agent[]>([]);
  const [tasks, setTasks] = useState<Task[]>([]);
  const [newMessage, setNewMessage] = useState('');
  const [mentionAgentId, setMentionAgentId] = useState<string>('');
  const [registeredToken, setRegisteredToken] = useState<string | null>(null);
  const [statusNotice, setStatusNotice] = useState<string | null>(null);
  const [pendingDraft, setPendingDraft] = useState<DocumentDraft | null>(null);
  const [conflictDetails, setConflictDetails] = useState<{
    message: string;
    conflictMarkdown?: string;
    currentBlob?: string;
  } | null>(null);
  const [replyToMessage, setReplyToMessage] = useState<Message | null>(null);
  const [pendingAttachments, setPendingAttachments] = useState<Attachment[]>([]);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [activeThreadRoot, setActiveThreadRoot] = useState<Message | null>(null);
  const [threadReplyText, setThreadReplyText] = useState('');
  const [threadReplies, setThreadReplies] = useState<Message[]>([]);
  const [unreadCounts, setUnreadCounts] = useState<Record<string, number>>({});
  const [isMoveModalOpen, setIsMoveModalOpen] = useState(false);
  const [moveNewPath, setMoveNewPath] = useState("");
  const [moveError, setMoveError] = useState<string | null>(null);
  const [showHistoryDrawer, setShowHistoryDrawer] = useState(false);
  const [previewRevision, setPreviewRevision] = useState<DocumentRevision | null>(null);
  const [previewContent, setPreviewContent] = useState<string | null>(null);
  const [stashedDraft, setStashedDraft] = useState<string | null>(null);
  const [showDiff, setShowDiff] = useState(false);
  const [selectedMessageIds, setSelectedMessageIds] = useState<string[]>([]);
  const [isDocFromMessagesModalOpen, setIsDocFromMessagesModalOpen] = useState(false);
  const [docFromMessagesPath, setDocFromMessagesPath] = useState('');
  const [docFromMessagesError, setDocFromMessagesError] = useState<string | null>(null);
  const [commentError, setCommentError] = useState<string | null>(null);
  const [isMobileDrawerOpen, setIsMobileDrawerOpen] = useState(false);
  const [mobileTab, setMobileTab] = useState<'room' | 'document'>('room');
  const [isSearchOpen, setIsSearchOpen] = useState(false);
  const [isAuditLogOpen, setIsAuditLogOpen] = useState(false);
  const [isWebhooksOpen, setIsWebhooksOpen] = useState(false);


  useEffect(() => {
    function handleKeyDown(e: KeyboardEvent) {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setIsSearchOpen((prev) => !prev);
      }
    }
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, []);

  useEffect(() => {
    if (!getStoredToken() && !isGuestMode()) return;
    api
      .me()
      .then(({ user: u }) => setUser(u))
      .catch(() => {
        setStoredToken(null);
        setGuestMode(false);
        setGuest(false);
      });
  }, []);

  useEffect(() => {
    if (!user) return;
    api.listWorkspaces().then(({ workspaces: list }) => {
      setWorkspaces(list);
      if (list[0]) setActiveWs(list[0]);
    });
  }, [user]);

  useEffect(() => {
    setActiveDoc(null);
    setDraft('');
    setHistory([]);
    setProposals([]);
    setComments([]);
    setNewComment('');
    setCommentLine('');
    setPendingDraft(null);
    setConflictDetails(null);
    setSelectedMessageIds([]);
    setPreviewRevision(null);
    setPreviewContent(null);
    setShowHistoryDrawer(false);
    setShowDiff(false);
    setIsMoveModalOpen(false);
    setIsDocFromMessagesModalOpen(false);
    setReplyToMessage(null);
    setActiveThreadRoot(null);
    setThreadReplies([]);
    setMessages([]);
    setCommentError(null);

    if (!activeWs) return;
    const wsId = activeWs.id;
    Promise.all([
      api.listRooms(wsId),
      api.listDocuments(wsId),
      api.listAgents(wsId),
      api.listTasks(wsId),
      api.listProposals(wsId),
      api.getUnreadSummaries(wsId),
    ]).then(([r, d, a, t, p, u]) => {
      setRooms(r.rooms);
      setActiveRoom(r.rooms[0] ?? null);
      setDocuments(d.documents);
      setAgents(a.agents);
      setTasks(t.tasks);
      setProposals(p.proposals);
      const counts: Record<string, number> = {};
      for (const item of u.unread) {
        counts[item.roomId] = item.unreadCount;
      }
      setUnreadCounts(counts);
      if (d.documents[0]) {
        void handleOpenDocument(d.documents[0], wsId);
      } else {
        setActiveDoc(null);
        setDraft('');
        setHistory([]);
        setComments([]);
      }
    });

    return connectRealtime(wsId, (ev) => {
      if (ev.type === 'message.created') {
        if (!ev.message.threadRootId) {
          setMessages((prev) =>
            prev.some((m) => m.id === ev.message.id) ? prev : [...prev, ev.message],
          );
        } else {
          setThreadReplies((prev) =>
            prev.some((m) => m.id === ev.message.id) ? prev : [...prev, ev.message],
          );
        }
        if (ev.message.roomId !== activeRoom?.id && ev.message.senderId !== user?.id) {
          setUnreadCounts((prev) => ({
            ...prev,
            [ev.message.roomId]: (prev[ev.message.roomId] ?? 0) + 1,
          }));
        }
      } else if (ev.type === 'document.updated') {
        setDocuments((prev) => {
          const rest = prev.filter((d) => d.id !== ev.document.id);
          return [...rest, ev.document].sort((a, b) => a.path.localeCompare(b.path));
        });
      } else if (ev.type === 'task.updated') {
        setTasks((prev) => [ev.task, ...prev.filter((t) => t.id !== ev.task.id)]);
      } else if (ev.type === 'proposal.updated') {
        setProposals((prev) => [ev.proposal, ...prev.filter((p) => p.id !== ev.proposal.id)]);
      } else if (ev.type === 'comment.created') {
        setComments((prev) =>
          prev.some((c) => c.id === ev.comment.id) ? prev : [...prev, ev.comment],
        );
      } else if (ev.type === 'comment.updated') {
        setComments((prev) =>
          prev.map((c) => (c.id === ev.comment.id ? ev.comment : c)),
        );
      } else if (ev.type === 'agent.presence') {
        setAgents((prev) =>
          prev.map((a) => (a.id === ev.agentId ? { ...a, online: ev.online } : a)),
        );
      }
    });
  }, [activeWs]);

  useEffect(() => {
    setReplyToMessage(null);
    setActiveThreadRoot(null);
    setThreadReplyText('');
    setThreadReplies([]);
    setSelectedMessageIds([]);
    if (!activeWs || !activeRoom) return;
    const wsId = activeWs.id;
    const roomId = activeRoom.id;
    api.listMessages(wsId, roomId).then((r) => setMessages(r.messages));
  }, [activeWs, activeRoom]);

  useEffect(() => {
    if (!activeWs || !activeRoom) return;
    const isVisible = typeof window === 'undefined' || window.innerWidth >= 768 || mobileTab === 'room';
    if (!isVisible) return;
    const wsId = activeWs.id;
    const roomId = activeRoom.id;
    api.markRoomRead(wsId, roomId).then(() => {
      setUnreadCounts((prev) => ({ ...prev, [roomId]: 0 }));
    }).catch(console.error);
  }, [activeWs, activeRoom, mobileTab]);

  useEffect(() => {
    if (!activeWs || !activeRoom || !activeThreadRoot) {
      setThreadReplies([]);
      return;
    }
    api
      .listMessages(activeWs.id, activeRoom.id, activeThreadRoot.id)
      .then((r) => {
        setThreadReplies(r.messages.filter((m) => m.threadRootId === activeThreadRoot.id));
      })
      .catch((err) => {
        console.error('Failed to load thread replies:', err);
      });
  }, [activeWs, activeRoom, activeThreadRoot]);

  async function handleAuth(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    try {
      const res =
        authMode === 'register'
          ? await api.register(email, displayName, password)
          : await api.login(email, password);
      setStoredToken(res.token);
      setUser(res.user);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Authentication failed');
    }
  }

  async function handleCreateWorkspace() {
    const name = prompt('Workspace name (e.g. Core Team):');
    if (!name) return;
    const slug = name
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-|-$/g, '');
    const { workspace } = await api.createWorkspace(name, slug || `ws-${Date.now()}`);
    setWorkspaces((prev) => [...prev, workspace]);
    setActiveWs(workspace);
  }

  async function handleCreateDocument() {
    if (!activeWs) return;
    const path = prompt('Markdown path (e.g. docs/spec.md):', 'docs/spec.md');
    if (!path) return;
    try {
      const { document } = await api.createDocument(
        activeWs.id,
        path,
        `# ${path.replace(/\.md$/, '')}\n\n`,
        activeRoom?.id,
      );
      setDocuments((prev) => {
        if (prev.some((d) => d.id === document.id)) return prev;
        return [...prev, document].sort((a, b) => a.path.localeCompare(b.path));
      });
      setActiveDoc(document);
      setDraft(document.content);
      setConflictDetails(null);
      setPreviewRevision(null);
      setPreviewContent(null);
      setShowDiff(false);
      setStashedDraft(null);
      const { revisions } = await api.documentHistory(activeWs.id, document.id);
      setHistory(revisions);
      setError(null);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to create document');
    }
  }

  async function handleEnterGuestMode() {
    setError(null);
    setGuestMode(true);
    setGuest(true);
    const { user: u } = await api.me();
    setUser(u);
  }

  async function handleOpenDocument(doc: DocumentSummary | string, explicitWsId?: string) {
    const wsId = explicitWsId ?? activeWs?.id;
    if (!wsId) return;
    const docId = typeof doc === 'string' ? doc : doc.id;
    const [{ document }, { revisions }, { comments: docComments }] = await Promise.all([
      api.readDocument(wsId, docId),
      api.documentHistory(wsId, docId),
      api.listDocumentComments(wsId, docId),
    ]);
    setActiveDoc(document);
    setHistory(revisions);
    setComments(docComments);
    setConflictDetails(null);
    setCommentError(null);
    setPreviewRevision(null);
    setPreviewContent(null);
    setShowDiff(false);
    setStashedDraft(null);
    setMobileTab('document');
    setIsMobileDrawerOpen(false);

    const savedDraft = user ? loadDraft(user.id, wsId, docId) : null;
    if (savedDraft && savedDraft.content !== document.content) {
      setPendingDraft(savedDraft);
      setDraft(document.content);
    } else {
      setPendingDraft(null);
      setDraft(document.content);
    }
  }

  async function handleSelectSearchMessage(roomId: string, messageId: string, threadRootId?: string | null) {
    if (activeRoom?.id !== roomId) {
      const targetRoom = rooms.find((r) => r.id === roomId);
      if (targetRoom) setActiveRoom(targetRoom);
    }
    setMobileTab('room');
    setIsMobileDrawerOpen(false);

    if (threadRootId) {
      let rootMsg = messages.find((m) => m.id === threadRootId);
      if (!rootMsg && activeWs) {
        try {
          const res = await api.listMessages(activeWs.id, roomId);
          rootMsg = res.messages.find((m) => m.id === threadRootId);
        } catch {
          // ignore error
        }
      }
      if (rootMsg) {
        setActiveThreadRoot(rootMsg);
      }
    } else {
      setActiveThreadRoot(null);
    }

    const highlightTarget = (retries = 3) => {
      const el = document.getElementById(`message-${messageId}`);
      if (el) {
        el.scrollIntoView({ behavior: 'smooth', block: 'center' });
        el.classList.add('ring-2', 'ring-indigo-500');
        setTimeout(() => el.classList.remove('ring-2', 'ring-indigo-500'), 2000);
      } else if (retries > 0) {
        setTimeout(() => highlightTarget(retries - 1), 150);
      }
    };

    setTimeout(() => highlightTarget(), 150);
  }

  function handleSelectSearchDocument(docId: string, _lineNumber?: number | null) {
    const targetDoc = documents.find((d) => d.id === docId);
    if (targetDoc) {
      void handleOpenDocument(targetDoc);
    } else {
      void handleOpenDocument(docId);
    }
    setMobileTab('document');
    setIsMobileDrawerOpen(false);
  }

  function handleDraftChange(value: string) {
    setDraft(value);
    if (user && activeWs && activeDoc && activeDoc.workspaceId === activeWs.id) {
      saveDraft(user.id, activeWs.id, activeDoc.id, value, activeDoc.headBlob);
    }
  }

  async function handleAddComment(e: React.FormEvent) {
    e.preventDefault();
    if (!activeWs || !activeDoc || activeDoc.workspaceId !== activeWs.id || !newComment.trim()) return;
    setCommentError(null);
    const lineCount = activeDoc.content.split('\n').length;
    let lineStart: number | undefined;

    if (commentLine.trim()) {
      const parsed = Number.parseInt(commentLine.trim(), 10);
      if (!Number.isFinite(parsed) || parsed < 1 || parsed > lineCount) {
        setCommentError(
          `Line ${commentLine.trim()} is out of range. Document has ${lineCount} line${lineCount === 1 ? '' : 's'} (valid range: 1–${lineCount}).`,
        );
        return;
      }
      lineStart = parsed;
    }

    try {
      await api.createDocumentComment(activeWs.id, activeDoc.id, newComment.trim(), {
        lineStart,
        lineEnd: lineStart,
      });
      setNewComment('');
      setCommentLine('');
      setCommentError(null);
    } catch (err) {
      setCommentError(err instanceof Error ? err.message : 'Failed to add comment');
    }
  }

  async function handleMoveDocument() {
    if (!activeWs || !activeDoc || activeDoc.workspaceId !== activeWs.id || previewRevision) return;
    const targetPath = moveNewPath.trim();
    if (!targetPath || targetPath === activeDoc.path) return;
    try {
      const { document: moved } = await api.moveDocument(
        activeWs.id,
        activeDoc.id,
        targetPath,
        activeDoc.headBlob ?? undefined,
      );
      setActiveDoc((prev) => (prev ? { ...prev, ...moved } : prev));
      setDocuments((prev) =>
        prev.map((d) => (d.id === moved.id ? { ...d, path: moved.path, headCommit: moved.headCommit, headBlob: moved.headBlob } : d)),
      );
      const newTitle = moved.path.replace(/\.md$/, '').split('/').pop() ?? moved.path;
      setMessages((prev) =>
        prev.map((m) => {
          let changed = false;
          let updatedMatDoc = m.metadata?.materializedDocument;
          if (updatedMatDoc && updatedMatDoc.documentId === moved.id) {
            updatedMatDoc = { ...updatedMatDoc, path: moved.path, title: newTitle };
            changed = true;
          }
          let updatedMatDocs = m.metadata?.materializedDocuments;
          if (updatedMatDocs && updatedMatDocs.some((d) => d.documentId === moved.id)) {
            updatedMatDocs = updatedMatDocs.map((d) =>
              d.documentId === moved.id ? { ...d, path: moved.path, title: newTitle } : d,
            );
            changed = true;
          }
          return changed
            ? {
                ...m,
                metadata: {
                  ...m.metadata,
                  ...(updatedMatDoc ? { materializedDocument: updatedMatDoc } : {}),
                  ...(updatedMatDocs ? { materializedDocuments: updatedMatDocs } : {}),
                },
              }
            : m;
        }),
      );
      const { revisions } = await api.documentHistory(activeWs.id, activeDoc.id);
      setHistory(revisions);
      setIsMoveModalOpen(false);
      setMoveError(null);
      setStatusNotice(`Moved document to ${moved.path}`);
    } catch (err) {
      setMoveError(err instanceof Error ? err.message : "Failed to move document");
    }
  }

  async function handlePreviewCommit(rev: DocumentRevision) {
    if (!activeWs || !activeDoc) return;
    try {
      if (!previewRevision) {
        setStashedDraft(draft);
      }
      const { document: snap } = await api.readDocument(activeWs.id, activeDoc.id, rev.commitSha);
      setPreviewRevision(rev);
      setPreviewContent(snap.content);
      setShowDiff(false);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to load historical revision");
    }
  }

  function handleBackToLatest() {
    if (stashedDraft !== null) {
      setDraft(stashedDraft);
    }
    setPreviewRevision(null);
    setPreviewContent(null);
    setShowDiff(false);
    setStashedDraft(null);
  }

  function handleToggleSelectMessage(messageId: string) {
    setSelectedMessageIds((prev) =>
      prev.includes(messageId) ? prev.filter((id) => id !== messageId) : [...prev, messageId],
    );
  }

  async function handleCreateDocFromMessages() {
    if (!activeWs || !activeRoom || selectedMessageIds.length === 0) return;
    const path = docFromMessagesPath.trim();
    if (!path) return;
    try {
      const { document: doc } = await api.createDocumentFromMessages(
        activeWs.id,
        path,
        activeRoom.id,
        selectedMessageIds,
      );
      setDocuments((prev) => {
        const rest = prev.filter((d) => d.id !== doc.id);
        return [...rest, doc].sort((a, b) => a.path.localeCompare(b.path));
      });
      const docTitle = doc.path.replace(/\.md$/, '').split('/').pop() ?? doc.path;
      const docLink = { documentId: doc.id, path: doc.path, title: docTitle };
      setMessages((prev) =>
        prev.map((m) => {
          if (selectedMessageIds.includes(m.id)) {
            const existingDocs = m.metadata?.materializedDocuments ?? [];
            const updatedDocs = existingDocs.some((d) => d.documentId === doc.id)
              ? existingDocs
              : [...existingDocs, docLink];
            return {
              ...m,
              metadata: {
                ...m.metadata,
                materializedDocument: docLink,
                materializedDocuments: updatedDocs,
              },
            };
          }
          return m;
        }),
      );
      setActiveDoc(doc);
      setDraft(doc.content);
      setSelectedMessageIds([]);
      setIsDocFromMessagesModalOpen(false);
      setDocFromMessagesError(null);
      setStatusNotice(`Created ${doc.path} from selected messages with source link`);
    } catch (err) {
      setDocFromMessagesError(err instanceof Error ? err.message : 'Failed to create document');
    }
  }
  async function handleSaveDocument() {
    if (!activeWs || !activeDoc || activeDoc.workspaceId !== activeWs.id) return;
    setError(null);
    setConflictDetails(null);
    try {
      const { document } = await api.saveDocument(
        activeWs.id,
        activeDoc.id,
        draft,
        activeDoc.headBlob,
        activeRoom?.id,
      );
      if (user) clearDraft(user.id, activeWs.id, activeDoc.id);
      setPendingDraft(null);
      setActiveDoc(document);
      setDraft(document.content);
      setStatusNotice(
        document.merged
          ? `Merged non-overlapping edits and committed ${document.headCommit.slice(0, 8)}`
          : `Committed ${document.headCommit.slice(0, 8)} to Git`,
      );
      const { revisions } = await api.documentHistory(activeWs.id, document.id);
      setHistory(revisions);
    } catch (err) {
      if (err instanceof ApiError && err.status === 409) {
        setConflictDetails({
          message: err.message,
          conflictMarkdown: err.details?.conflictMarkdown as string | undefined,
          currentBlob: err.details?.currentBlob as string | undefined,
        });
      } else {
        setError(err instanceof Error ? err.message : 'Save failed');
      }
    }
  }

  async function handleRegisterAgent() {
    if (!activeWs) return;
    const name = prompt('Agent name (e.g. DocReviewer):');
    if (!name) return;
    const { agent, token } = await api.registerAgent(activeWs.id, name, 'External Agent runtime', [
      'markdown.propose',
      'room.reply',
    ]);
    setAgents((prev) => [...prev, agent]);
    setRegisteredToken(token);
  }

  async function handleAttachFile(e: React.ChangeEvent<HTMLInputElement>) {
    if (!activeWs || !e.target.files || e.target.files.length === 0) return;
    const file = e.target.files[0];
    e.target.value = '';
    if (!file) return;
    if (file.size > 5 * 1024 * 1024) {
      setError('File exceeds maximum size limit of 5 MiB');
      return;
    }
    try {
      const base64 = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => {
          const res = reader.result as string;
          const commaIdx = res.indexOf(',');
          resolve(commaIdx >= 0 ? res.slice(commaIdx + 1) : res);
        };
        reader.onerror = reject;
        reader.readAsDataURL(file);
      });
      const { attachment } = await api.uploadAttachment(
        activeWs.id,
        file.name,
        file.type || 'application/octet-stream',
        base64,
      );
      setPendingAttachments((prev) => [...prev, attachment]);
      setStatusNotice(`Attached ${attachment.filename}`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to upload attachment');
    }
  }

  async function handleSendMessage(e: React.FormEvent) {
    e.preventDefault();
    if (!activeWs || !activeRoom || (!newMessage.trim() && pendingAttachments.length === 0)) return;
    const mentions = mentionAgentId ? [mentionAgentId] : [];
    await api.sendMessage(
      activeWs.id,
      activeRoom.id,
      newMessage.trim() || `[Attached ${pendingAttachments.length} file${pendingAttachments.length > 1 ? 's' : ''}]`,
      mentions,
      {
        ...(replyToMessage ? { replyToMessageId: replyToMessage.id } : {}),
        ...(pendingAttachments.length > 0 ? { attachments: pendingAttachments } : {}),
      },
    );
    setNewMessage('');
    setMentionAgentId('');
    setReplyToMessage(null);
    setPendingAttachments([]);
  }

  async function handleSendThreadReply(e: React.FormEvent) {
    e.preventDefault();
    if (!activeWs || !activeRoom || !activeThreadRoot || !threadReplyText.trim()) return;
    const { message: replyMsg } = await api.sendMessage(
      activeWs.id,
      activeRoom.id,
      threadReplyText.trim(),
      [],
      {
        threadRootId: activeThreadRoot.id,
        replyToMessageId: activeThreadRoot.id,
      },
    );
    setThreadReplies((prev) =>
      prev.some((m) => m.id === replyMsg.id) ? prev : [...prev, replyMsg],
    );
    setThreadReplyText('');
  }

  async function handleMarkRoomRead() {
    if (!activeWs || !activeRoom) return;
    const roomId = activeRoom.id;
    await api.markRoomRead(activeWs.id, roomId);
    setUnreadCounts((prev) => ({ ...prev, [roomId]: 0 }));
  }

  async function handleProposalDecision(proposalId: string, accept: boolean) {
    if (!activeWs) return;
    if (accept) {
      const res = await api.acceptProposal(activeWs.id, proposalId);
      if (activeDoc?.id === res.document.id) {
        setActiveDoc(res.document);
        setDraft(res.document.content);
      }
    } else {
      await api.rejectProposal(activeWs.id, proposalId);
    }
  }

  if (!user) {
    return (
      <div className="min-h-screen flex items-center justify-center p-6">
        <div className="w-full max-w-md rounded-2xl border border-slate-800 bg-slate-900/90 p-8 shadow-xl">
          <h1 className="text-2xl font-semibold tracking-tight">Didadi</h1>
          <p className="mt-1 text-sm text-slate-400">
            Agent-native workspace backed by Git &amp; PostgreSQL
          </p>
          <div className="mt-6 flex gap-2">
            <button
              type="button"
              onClick={() => setAuthMode('register')}
              className={`flex-1 rounded-lg px-3 py-2 text-sm font-medium ${
                authMode === 'register' ? 'bg-indigo-600 text-white' : 'bg-slate-800 text-slate-300'
              }`}
            >
              Register
            </button>
            <button
              type="button"
              onClick={() => setAuthMode('login')}
              className={`flex-1 rounded-lg px-3 py-2 text-sm font-medium ${
                authMode === 'login' ? 'bg-indigo-600 text-white' : 'bg-slate-800 text-slate-300'
              }`}
            >
              Sign In
            </button>
          </div>
          <form onSubmit={handleAuth} className="mt-5 space-y-4">
            {authMode === 'register' && (
              <input
                type="text"
                required
                placeholder="Display name"
                value={displayName}
                onChange={(e) => setDisplayName(e.target.value)}
                className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm"
              />
            )}
            <input
              type="email"
              required
              placeholder="Email"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm"
            />
            <input
              type="password"
              required
              minLength={8}
              placeholder="Password (min 8 chars)"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm"
            />
            {error && <p className="text-sm text-rose-400">{error}</p>}
            <button
              type="submit"
              className="w-full rounded-lg bg-indigo-600 py-2.5 text-sm font-medium text-white hover:bg-indigo-500"
            >
              {authMode === 'register' ? 'Create Account' : 'Sign In'}
            </button>
          </form>
          <div className="mt-5 border-t border-slate-800 pt-5">
            <button
              type="button"
              onClick={() => void handleEnterGuestMode()}
              className="w-full rounded-lg border border-slate-700 bg-slate-800/80 py-2.5 text-sm font-medium text-slate-100 hover:bg-slate-800"
            >
              Continue as Guest (Local Preview)
            </button>
            <p className="mt-2 text-center text-xs text-slate-400">
              Try Git documents, Agent proposals &amp; anchored comments directly in your browser without a backend server.
            </p>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="flex h-screen flex-col">
      {guest && (
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-amber-800/70 bg-amber-950/60 px-4 py-1.5 text-xs text-amber-200">
          <span>
            <strong>Guest Preview Mode</strong> · Running locally in your browser (not connected to a self-hosted Git/PostgreSQL server).
          </span>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => {
                if (
                  window.confirm(
                    'Reset the guest demo? This will restore the sample documents and clear all local edits, drafts, and messages.',
                  )
                ) {
                  resetGuestState();
                  window.location.reload();
                }
              }}
              className="rounded bg-amber-900/70 px-2 py-0.5 hover:bg-amber-800"
            >
              Reset Demo
            </button>
            <button
              type="button"
              onClick={() => {
                setGuestMode(false);
                setGuest(false);
                setUser(null);
              }}
              className="rounded bg-slate-800 px-2 py-0.5 text-slate-200 hover:bg-slate-700"
            >
              Sign In
            </button>
          </div>
        </div>
      )}
      <header className="flex items-center justify-between border-b border-slate-800 bg-slate-900 px-4 py-2.5">
        <div className="flex items-center gap-3">
          <button
            type="button"
            onClick={() => setIsMobileDrawerOpen(true)}
            className="md:hidden rounded p-1 text-slate-400 hover:bg-slate-800 hover:text-white"
            aria-label="Open navigation drawer"
          >
            <Menu className="h-5 w-5" />
          </button>
          <span className="font-semibold tracking-tight text-indigo-400">Didadi</span>
          <select
            value={activeWs?.id ?? ''}
            onChange={(e) => setActiveWs(workspaces.find((w) => w.id === e.target.value) ?? null)}
            className="rounded-md border border-slate-700 bg-slate-950 px-2.5 py-1 text-sm"
          >
            {workspaces.map((ws) => (
              <option key={ws.id} value={ws.id}>
                {ws.name}
              </option>
            ))}
          </select>
          <button
            type="button"
            onClick={handleCreateWorkspace}
            className="inline-flex items-center gap-1 rounded-md bg-slate-800 px-2.5 py-1 text-xs hover:bg-slate-700"
          >
            <Plus className="h-3.5 w-3.5" /> Workspace
          </button>
          <button
            type="button"
            onClick={() => setIsSearchOpen(true)}
            className="inline-flex items-center gap-1.5 rounded-md border border-slate-700 bg-slate-950 px-2.5 py-1 text-xs text-slate-300 hover:border-slate-500 hover:text-white transition"
            title="Search messages & documents (Cmd+K)"
            aria-label="Search workspace"
          >
            <Search className="h-3.5 w-3.5 text-slate-400" />
            <span className="hidden sm:inline">Search</span>
            <kbd className="hidden sm:inline rounded bg-slate-800 px-1 py-0.5 text-[10px] text-slate-400 font-mono">⌘K</kbd>
          </button>
          <button
            type="button"
            onClick={() => setIsAuditLogOpen(true)}
            className="inline-flex items-center gap-1.5 rounded-md border border-slate-700 bg-slate-950 px-2.5 py-1 text-xs text-slate-300 hover:border-slate-500 hover:text-white transition"
            title="View workspace audit log"
            aria-label="View workspace audit log"
          >
            <Shield className="h-3.5 w-3.5 text-slate-400" />
            <span className="hidden sm:inline">Audit Log</span>
          </button>
          <button
            type="button"
            onClick={() => setIsWebhooksOpen(true)}
            className="inline-flex items-center gap-1.5 rounded-md border border-slate-700 bg-slate-950 px-2.5 py-1 text-xs text-slate-300 hover:border-slate-500 hover:text-white transition"
            title="Manage outbound webhooks"
            aria-label="Manage outbound webhooks"
          >
            <Webhook className="h-3.5 w-3.5 text-slate-400" />
            <span className="hidden sm:inline">Webhooks</span>
          </button>
        </div>

        <div className="flex items-center gap-3 text-sm text-slate-300">
          <span>{user.displayName}</span>
          <button
            type="button"
            onClick={() => {
              void api.logout();
              setStoredToken(null);
              setGuestMode(false);
              setGuest(false);
              setUser(null);
            }}
            className="inline-flex items-center gap-1 rounded-md bg-slate-800 px-2.5 py-1 text-xs hover:bg-slate-700"
          >
            <LogOut className="h-3.5 w-3.5" /> {guest ? 'Exit Guest' : 'Sign Out'}
          </button>
        </div>
      </header>

      {registeredToken && (
        <div className="flex items-center justify-between bg-emerald-950/80 px-4 py-2 text-xs text-emerald-200 border-b border-emerald-800">
          <span>
            One-time Agent token (copy now, never shown again):{' '}
            <code className="rounded bg-black/40 px-1.5 py-0.5 font-mono">{registeredToken}</code>
          </span>
          <button type="button" onClick={() => setRegisteredToken(null)}>
            <X className="h-4 w-4" />
          </button>
        </div>
      )}

      {!activeWs ? (
        <div className="flex flex-1 items-center justify-center">
          <button
            type="button"
            onClick={handleCreateWorkspace}
            className="rounded-xl bg-indigo-600 px-5 py-3 text-sm font-medium hover:bg-indigo-500"
          >
            Create your first Workspace
          </button>
        </div>
      ) : (
        <>
          <div className="flex flex-1 flex-col overflow-hidden md:grid md:grid-cols-12">
          {/* Mobile Navigation Drawer */}
          {isMobileDrawerOpen && (
            <div className="fixed inset-0 z-50 flex md:hidden">
              <div
                className="fixed inset-0 bg-black/60 backdrop-blur-xs"
                onClick={() => setIsMobileDrawerOpen(false)}
              />
              <aside className="relative flex w-72 flex-col gap-5 overflow-y-auto border-r border-slate-800 bg-slate-900 p-4 shadow-2xl">
                <div className="flex items-center justify-between border-b border-slate-800 pb-3">
                  <span className="font-semibold text-slate-200">Navigation</span>
                  <button
                    type="button"
                    onClick={() => setIsMobileDrawerOpen(false)}
                    className="rounded p-1 text-slate-400 hover:bg-slate-800 hover:text-white"
                    aria-label="Close navigation drawer"
                  >
                    <X className="h-4 w-4" />
                  </button>
                </div>

                <section>
                  <div className="mb-2 flex items-center justify-between text-xs font-semibold uppercase tracking-wider text-slate-400">
                    <span>Git Documents</span>
                    <button
                      type="button"
                      onClick={() => {
                        setIsMobileDrawerOpen(false);
                        void handleCreateDocument();
                      }}
                      className="hover:text-white"
                    >
                      <Plus className="h-4 w-4" />
                    </button>
                  </div>
                  <ul className="space-y-1">
                    {documents.map((doc) => (
                      <li key={doc.id}>
                        <button
                          type="button"
                          onClick={() => {
                            void handleOpenDocument(doc);
                            setMobileTab('document');
                            setIsMobileDrawerOpen(false);
                          }}
                          className={`flex w-full items-center gap-2 rounded-md px-2.5 py-1.5 text-left text-sm ${
                            activeDoc?.id === doc.id ? 'bg-indigo-600/20 text-indigo-300' : 'hover:bg-slate-800 text-slate-300'
                          }`}
                        >
                          <FileText className="h-4 w-4 shrink-0" />
                          <span className="truncate">{doc.path}</span>
                        </button>
                      </li>
                    ))}
                  </ul>
                </section>

                <section>
                  <div className="mb-2 text-xs font-semibold uppercase tracking-wider text-slate-400">
                    Rooms
                  </div>
                  <ul className="space-y-1">
                    {rooms.map((room) => (
                      <li key={room.id}>
                        <button
                          type="button"
                          onClick={() => {
                            setActiveRoom(room);
                            setMobileTab('room');
                            setIsMobileDrawerOpen(false);
                            setReplyToMessage(null);
                            setActiveThreadRoot(null);
                            setThreadReplyText('');
                            setThreadReplies([]);
                          }}
                          className={`flex w-full items-center gap-2 rounded-md px-2.5 py-1.5 text-left text-sm ${
                            activeRoom?.id === room.id ? 'bg-slate-800 text-white' : 'text-slate-300 hover:bg-slate-800/60'
                          }`}
                        >
                          <Hash className="h-4 w-4 shrink-0 text-slate-500" />
                          <span className="truncate">{room.name}</span>
                          {Boolean(unreadCounts[room.id]) && (
                            <span className="ml-auto rounded-full bg-indigo-600 px-1.5 py-0.5 text-[10px] font-semibold text-white">
                              {unreadCounts[room.id]}
                            </span>
                          )}
                        </button>
                      </li>
                    ))}
                  </ul>
                </section>

                <section>
                  <div className="mb-2 flex items-center justify-between text-xs font-semibold uppercase tracking-wider text-slate-400">
                    <span>External Agents</span>
                    <button
                      type="button"
                      onClick={() => {
                        setIsMobileDrawerOpen(false);
                        void handleRegisterAgent();
                      }}
                      className="hover:text-white"
                    >
                      <Plus className="h-4 w-4" />
                    </button>
                  </div>
                  <ul className="space-y-1.5">
                    {agents.map((ag) => (
                      <li key={ag.id} className="flex items-center justify-between rounded-md bg-slate-950/60 px-2.5 py-1.5 text-xs">
                        <span className="flex items-center gap-2">
                          <Bot className="h-3.5 w-3.5 text-indigo-400" />
                          {ag.name}
                        </span>
                        <span className={ag.online ? 'text-emerald-400' : 'text-slate-500'}>
                          {ag.online ? 'online' : 'offline'}
                        </span>
                      </li>
                    ))}
                  </ul>
                </section>
              </aside>
            </div>
          )}

          {/* Desktop Left Navigation */}
          <aside className="hidden md:flex md:col-span-3 lg:col-span-3 flex-col gap-5 overflow-y-auto border-r border-slate-800 bg-slate-900/60 p-4">
            <section>
              <div className="mb-2 flex items-center justify-between text-xs font-semibold uppercase tracking-wider text-slate-400">
                <span>Git Documents</span>
                <button type="button" onClick={handleCreateDocument} className="hover:text-white">
                  <Plus className="h-4 w-4" />
                </button>
              </div>
              <ul className="space-y-1">
                {documents.map((doc) => (
                  <li key={doc.id}>
                    <button
                      type="button"
                      onClick={() => handleOpenDocument(doc)}
                      className={`flex w-full items-center gap-2 rounded-md px-2.5 py-1.5 text-left text-sm ${
                        activeDoc?.id === doc.id ? 'bg-indigo-600/20 text-indigo-300' : 'hover:bg-slate-800'
                      }`}
                    >
                      <FileText className="h-4 w-4 shrink-0" />
                      <span className="truncate">{doc.path}</span>
                    </button>
                  </li>
                ))}
              </ul>
            </section>

            <section>
              <div className="mb-2 text-xs font-semibold uppercase tracking-wider text-slate-400">
                Rooms
              </div>
              <ul className="space-y-1">
                {rooms.map((room) => (
                  <li key={room.id}>
                    <button
                      type="button"
                      onClick={() => {
                        setActiveRoom(room);
                        setReplyToMessage(null);
                        setActiveThreadRoot(null);
                        setThreadReplyText('');
                        setThreadReplies([]);
                      }}
                      className={`flex w-full items-center gap-2 rounded-md px-2.5 py-1.5 text-left text-sm ${
                        activeRoom?.id === room.id ? 'bg-slate-800 text-white' : 'text-slate-300 hover:bg-slate-800/60'
                      }`}
                    >
                      <Hash className="h-4 w-4 shrink-0 text-slate-500" />
                      <span className="truncate">{room.name}</span>
                      {Boolean(unreadCounts[room.id]) && (
                        <span className="ml-auto rounded-full bg-indigo-600 px-1.5 py-0.5 text-[10px] font-semibold text-white">
                          {unreadCounts[room.id]}
                        </span>
                      )}
                    </button>
                  </li>
                ))}
              </ul>
            </section>

            <section>
              <div className="mb-2 flex items-center justify-between text-xs font-semibold uppercase tracking-wider text-slate-400">
                <span>External Agents</span>
                <button type="button" onClick={handleRegisterAgent} className="hover:text-white">
                  <Plus className="h-4 w-4" />
                </button>
              </div>
              <ul className="space-y-1.5">
                {agents.map((ag) => (
                  <li key={ag.id} className="flex items-center justify-between rounded-md bg-slate-950/60 px-2.5 py-1.5 text-xs">
                    <span className="flex items-center gap-2">
                      <Bot className="h-3.5 w-3.5 text-indigo-400" />
                      {ag.name}
                    </span>
                    <span className={ag.online ? 'text-emerald-400' : 'text-slate-500'}>
                      {ag.online ? 'online' : 'offline'}
                    </span>
                  </li>
                ))}
              </ul>
            </section>
          </aside>

          {/* Center Document & Proposals Pane */}
          <main className={`flex flex-col overflow-hidden border-r border-slate-800 ${
            mobileTab === 'document' ? 'flex-1 md:flex md:col-span-5 lg:col-span-5' : 'hidden md:flex md:col-span-5 lg:col-span-5'
          }`}>
            {activeDoc && activeDoc.workspaceId === activeWs?.id ? (
              <>
                <div className="flex items-center justify-between border-b border-slate-800 px-4 py-2.5">
                  <div className="flex items-center gap-3">
                    <div className="flex items-center gap-1.5">
                      <span className="text-sm font-medium">{activeDoc.path}</span>
                      <button
                        type="button"
                        onClick={() => {
                          setMoveNewPath(activeDoc.path);
                          setMoveError(null);
                          setIsMoveModalOpen(true);
                        }}
                        className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-xs text-slate-400 hover:bg-slate-800 hover:text-slate-200"
                        title="Rename or move document"
                      >
                        <Pencil className="h-3 w-3" />
                        <span>Rename</span>
                      </button>
                      {activeDoc.sourceMessageId && (
                        <button
                          type="button"
                          onClick={() => {
                            if (activeDoc.roomId) {
                              const found = rooms.find((r) => r.id === activeDoc.roomId);
                              if (found) setActiveRoom(found);
                            }
                            setMobileTab('room');
                            setStatusNotice('Document materialized from source room discussion');
                          }}
                          className="inline-flex items-center gap-1 rounded border border-indigo-800 bg-indigo-950/60 px-2 py-0.5 text-xs text-indigo-300 hover:bg-indigo-900/60"
                          title="Jump to source room discussion"
                        >
                          <MessageSquare className="h-3 w-3" />
                          <span>Source Discussion</span>
                        </button>
                      )}
                    </div>
                    <button
                      type="button"
                      onClick={() => {
                        setShowHistoryDrawer((prev) => !prev);
                        if (!showHistoryDrawer && activeWs && activeDoc) {
                          api.documentHistory(activeWs.id, activeDoc.id).then(({ revisions }) => setHistory(revisions));
                        }
                      }}
                      className="flex items-center gap-1.5 rounded px-2 py-0.5 text-xs text-slate-400 hover:bg-slate-850 hover:text-slate-200 border border-slate-800"
                      title="View version history"
                    >
                      <History className="h-3.5 w-3.5 text-indigo-400" />
                      <code>{activeDoc.headCommit.slice(0, 8)}</code>
                      <span>· {history.length} commits</span>
                    </button>
                  </div>
                  {previewRevision ? (
                    <button
                      type="button"
                      onClick={handleBackToLatest}
                      className="inline-flex items-center gap-1.5 rounded-lg bg-amber-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-amber-500"
                    >
                      <ArrowLeft className="h-3.5 w-3.5" /> Back to Latest
                    </button>
                  ) : (
                    <button
                      type="button"
                      onClick={handleSaveDocument}
                      className="inline-flex items-center gap-1.5 rounded-lg bg-indigo-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-indigo-500"
                    >
                      <Save className="h-3.5 w-3.5" /> Save to Git
                    </button>
                  )}
                </div>
                {previewRevision && (
                  <div className="flex items-center justify-between border-b border-amber-600/40 bg-amber-950/40 px-4 py-2 text-xs text-amber-200">
                    <div className="flex items-center gap-2 truncate mr-2">
                      <Eye className="h-4 w-4 text-amber-400 shrink-0" />
                      <span className="font-semibold shrink-0">Historical Snapshot:</span>
                      <code className="rounded bg-amber-900/60 px-1.5 py-0.5 font-mono">{previewRevision.commitSha.slice(0, 8)}</code>
                      <span className="truncate text-amber-300">"{previewRevision.subject}" by {previewRevision.authorName} ({new Date(previewRevision.committedAt).toLocaleDateString()})</span>
                    </div>
                    <div className="flex items-center gap-2 shrink-0">
                      <button
                        type="button"
                        onClick={() => setShowDiff((prev) => !prev)}
                        className="inline-flex items-center gap-1 rounded border border-amber-700/60 px-2 py-1 text-amber-300 hover:bg-amber-900/50"
                      >
                        <GitCompare className="h-3.5 w-3.5" />
                        {showDiff ? "View Snapshot" : "Diff vs Latest"}
                      </button>
                      <button
                        type="button"
                        onClick={handleBackToLatest}
                        className="inline-flex items-center gap-1 rounded bg-amber-600 px-2.5 py-1 font-medium text-white hover:bg-amber-500"
                      >
                        <ArrowLeft className="h-3.5 w-3.5" />
                        Back to Latest
                      </button>
                    </div>
                  </div>
                )}
                {statusNotice && (
                  <div className="bg-indigo-950/60 px-4 py-1.5 text-xs text-indigo-200">{statusNotice}</div>
                )}
                {error && <div className="bg-rose-950/70 px-4 py-1.5 text-xs text-rose-200">{error}</div>}
                {pendingDraft && (
                  <div className="flex items-center justify-between border-b border-amber-600/40 bg-amber-950/40 px-4 py-2 text-xs text-amber-200">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-semibold">Unsaved Draft:</span>
                      <span>Recovered local changes from {new Date(pendingDraft.savedAt).toLocaleTimeString()}</span>
                      {pendingDraft.baseBlob && activeDoc && pendingDraft.baseBlob !== activeDoc.headBlob && (
                        <span
                          className="rounded bg-amber-800/80 px-1.5 py-0.5 text-[10px] text-amber-100 font-mono"
                          title={`Draft was based on revision ${pendingDraft.baseBlob.slice(0, 8)}, but current document revision is ${activeDoc.headBlob.slice(0, 8)}`}
                        >
                          Stale Base ({pendingDraft.baseBlob.slice(0, 8)})
                        </span>
                      )}
                    </div>
                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        onClick={() => {
                          setDraft(pendingDraft.content);
                          setPendingDraft(null);
                        }}
                        className="rounded bg-amber-600 px-2.5 py-1 font-medium text-white hover:bg-amber-500"
                      >
                        Restore Draft
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          if (user && activeWs && activeDoc) {
                            clearDraft(user.id, activeWs.id, activeDoc.id);
                          }
                          setPendingDraft(null);
                        }}
                        className="rounded border border-amber-700/60 px-2 py-1 text-amber-300 hover:bg-amber-900/50"
                      >
                        Discard
                      </button>
                    </div>
                  </div>
                )}
                {conflictDetails && (
                  <div className="border-b border-rose-600/40 bg-rose-950/40 p-4 text-xs text-rose-200">
                    <div className="flex items-center justify-between font-semibold text-rose-100">
                      <span>Git Merge Conflict (409 CONFLICT)</span>
                      <button
                        type="button"
                        onClick={() => setConflictDetails(null)}
                        className="text-rose-400 hover:text-white"
                      >
                        Dismiss
                      </button>
                    </div>
                    <p className="mt-1 text-slate-300">
                      {conflictDetails.message}. Another member committed changes to the same section.
                      Your local draft is preserved below.
                    </p>
                    {conflictDetails.conflictMarkdown && (
                      <div className="mt-2">
                        <div className="mb-1 font-semibold text-slate-400">Conflict Preview:</div>
                        <pre className="max-h-40 overflow-y-auto rounded bg-slate-950 p-2 font-mono text-[11px] text-slate-300">
                          {conflictDetails.conflictMarkdown}
                        </pre>
                        <div className="mt-2 flex gap-2">
                          <button
                            type="button"
                            onClick={() => {
                              if (conflictDetails.conflictMarkdown) {
                                handleDraftChange(conflictDetails.conflictMarkdown);
                              }
                              setConflictDetails(null);
                            }}
                            className="rounded bg-rose-700 px-2.5 py-1 font-medium text-white hover:bg-rose-600"
                          >
                            Load Conflict Markers into Editor
                          </button>
                          <button
                            type="button"
                            onClick={() => {
                              if (activeDoc) {
                                void handleOpenDocument(activeDoc);
                                if (user && activeWs) clearDraft(user.id, activeWs.id, activeDoc.id);
                              }
                              setConflictDetails(null);
                            }}
                            className="rounded border border-rose-700 px-2.5 py-1 text-rose-300 hover:bg-rose-900/50"
                          >
                            Reset to Latest Server Commit
                          </button>
                        </div>
                      </div>
                    )}
                  </div>
                )}
                {previewRevision && showDiff ? (
                  <div className="flex-1 overflow-y-auto bg-slate-950 p-4 font-mono text-xs">
                    <div className="mb-2 text-slate-400 border-b border-slate-800 pb-2 flex justify-between">
                      <span>--- Historical ({previewRevision.commitSha.slice(0, 8)})</span>
                      <span>+++ Latest HEAD ({activeDoc.headCommit.slice(0, 8)})</span>
                    </div>
                    <div className="space-y-0.5">
                      {computeLineDiff(previewContent ?? "", activeDoc.content).map((line, idx) => (
                        <div
                          key={idx}
                          className={`flex px-2 py-0.5 rounded ${
                            line.type === "added"
                              ? "bg-emerald-950/50 text-emerald-300"
                              : line.type === "removed"
                                ? "bg-rose-950/50 text-rose-300"
                                : "text-slate-400"
                          }`}
                        >
                          <span className="w-8 shrink-0 select-none text-slate-600 text-right pr-2">
                            {line.type === "removed" ? line.oldLineNumber : line.newLineNumber ?? ""}
                          </span>
                          <span className="w-4 shrink-0 select-none font-bold">
                            {line.type === "added" ? "+" : line.type === "removed" ? "-" : " "}
                          </span>
                          <span className="whitespace-pre-wrap">{line.text}</span>
                        </div>
                      ))}
                    </div>
                  </div>
                ) : previewRevision ? (
                  <div className="flex-1 flex flex-col bg-slate-950">
                    <div className="bg-slate-900/60 px-4 py-1 text-[11px] text-slate-400 border-b border-slate-800 flex justify-between">
                      <span>Read-only preview of commit {previewRevision.commitSha.slice(0, 8)}</span>
                      <span>Draft edits are stashed and will be restored on "Back to Latest"</span>
                    </div>
                    <textarea
                      readOnly
                      value={previewContent ?? ""}
                      className="flex-1 resize-none bg-slate-950 p-4 font-mono text-sm leading-relaxed text-slate-300 focus:outline-none cursor-not-allowed opacity-90"
                    />
                  </div>
                ) : (
                  <textarea
                    value={draft}
                    onChange={(e) => handleDraftChange(e.target.value)}
                    className="flex-1 resize-none bg-slate-950 p-4 font-mono text-sm leading-relaxed text-slate-100 focus:outline-none"
                  />
                )}
                {showHistoryDrawer && (
                  <div className="max-h-60 overflow-y-auto border-t border-slate-800 bg-slate-900/80 p-3">
                    <div className="mb-2 flex items-center justify-between text-xs font-semibold text-slate-200">
                      <div className="flex items-center gap-1.5">
                        <History className="h-4 w-4 text-indigo-400" />
                        <span>Git Version History ({history.length} commits)</span>
                      </div>
                      <button
                        type="button"
                        onClick={() => setShowHistoryDrawer(false)}
                        className="text-slate-400 hover:text-white"
                      >
                        <X className="h-3.5 w-3.5" />
                      </button>
                    </div>
                    <div className="space-y-1.5">
                      {history.map((rev) => {
                        const isHead = rev.commitSha === activeDoc.headCommit;
                        const isSelected = previewRevision?.commitSha === rev.commitSha;
                        return (
                          <div
                            key={rev.commitSha}
                            className={`flex items-center justify-between rounded-lg border p-2 text-xs transition-colors ${
                              isSelected
                                ? "border-amber-500 bg-amber-950/40 text-amber-200"
                                : isHead
                                  ? "border-indigo-600/40 bg-indigo-950/20 text-slate-200"
                                  : "border-slate-800 bg-slate-950/40 text-slate-300 hover:border-slate-700"
                            }`}
                          >
                            <div className="flex flex-col gap-0.5 truncate mr-2">
                              <div className="flex items-center gap-1.5">
                                <code className="font-mono font-bold text-[11px] text-indigo-400">
                                  {rev.commitSha.slice(0, 8)}
                                </code>
                                {isHead && (
                                  <span className="rounded bg-indigo-600/40 px-1.5 py-0.2 text-[10px] font-semibold text-indigo-300">
                                    HEAD
                                  </span>
                                )}
                                <span className="font-medium text-slate-200 truncate">{rev.subject}</span>
                              </div>
                              <span className="text-[11px] text-slate-500">
                                {rev.authorName} · {new Date(rev.committedAt).toLocaleDateString()}
                              </span>
                            </div>
                            <div className="shrink-0 flex items-center gap-1">
                              {isHead && previewRevision ? (
                                <button
                                  type="button"
                                  onClick={handleBackToLatest}
                                  className="rounded bg-indigo-600 px-2 py-0.5 text-[11px] text-white hover:bg-indigo-500"
                                >
                                  HEAD
                                </button>
                              ) : !isSelected ? (
                                <button
                                  type="button"
                                  onClick={() => handlePreviewCommit(rev)}
                                  className="rounded border border-slate-700 px-2 py-0.5 text-[11px] text-slate-300 hover:bg-slate-800 hover:text-white"
                                >
                                  Preview
                                </button>
                              ) : (
                                <span className="text-[11px] text-amber-400 font-semibold px-1">Viewing</span>
                              )}
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  </div>
                )}
                {proposals.filter((p) => p.documentId === activeDoc.id && p.status === 'open').length > 0 && (
                  <div className="max-h-56 overflow-y-auto border-t border-slate-800 bg-slate-900/80 p-3">
                    <div className="mb-2 flex items-center gap-1.5 text-xs font-semibold text-amber-300">
                      <GitPullRequest className="h-4 w-4" /> Open Proposals
                    </div>
                    {proposals
                      .filter((p) => p.documentId === activeDoc.id && p.status === 'open')
                      .map((p) => (
                        <div key={p.id} className="mb-2 rounded-lg border border-slate-700 bg-slate-950 p-3 text-xs">
                          <div className="flex items-center justify-between">
                            <span className="font-medium">
                              {p.authorName}: {p.summary}
                            </span>
                            <div className="flex gap-1.5">
                              <button
                                type="button"
                                onClick={() => handleProposalDecision(p.id, true)}
                                className="inline-flex items-center gap-1 rounded bg-emerald-600 px-2 py-1 text-white"
                              >
                                <Check className="h-3 w-3" /> Accept
                              </button>
                              <button
                                type="button"
                                onClick={() => handleProposalDecision(p.id, false)}
                                className="inline-flex items-center gap-1 rounded bg-slate-700 px-2 py-1 text-slate-200"
                              >
                                <X className="h-3 w-3" /> Reject
                              </button>
                            </div>
                          </div>
                          <pre className="mt-2 overflow-x-auto rounded bg-black/50 p-2 font-mono text-[11px] text-slate-300">
                            {p.diff}
                          </pre>
                        </div>
                      ))}
                  </div>
                )}
                <div className="max-h-56 overflow-y-auto border-t border-slate-800 bg-slate-900/60 p-3">
                  <div className="mb-2 flex items-center gap-1.5 text-xs font-semibold text-slate-300">
                    <MessageSquare className="h-3.5 w-3.5 text-indigo-400" />
                    Comments ({comments.filter((c) => c.documentId === activeDoc.id).length})
                  </div>
                  <div className="space-y-2 mb-2">
                    {comments
                      .filter((c) => c.documentId === activeDoc.id)
                      .map((c) => (
                        <div key={c.id} className="rounded-lg border border-slate-800 bg-slate-950/90 p-2.5 text-xs">
                          <div className="flex items-center justify-between text-[11px] text-slate-400">
                            <span className="font-medium text-slate-200">
                              {c.authorName}
                              {c.lineStart ? ` · L${c.lineStart}` : ''}
                              {` · ${c.commitSha.slice(0, 7)}`}
                            </span>
                            <div className="flex items-center gap-2">
                              <span
                                className={
                                  c.status === 'resolved'
                                    ? 'text-emerald-400'
                                    : c.status === 'outdated'
                                      ? 'text-amber-400'
                                      : 'text-indigo-300'
                                }
                              >
                                {c.status}
                              </span>
                              <button
                                type="button"
                                onClick={() =>
                                  api.updateDocumentComment(
                                    activeWs.id,
                                    activeDoc.id,
                                    c.id,
                                    c.status === 'resolved' ? 'open' : 'resolved',
                                  )
                                }
                                className="text-slate-400 hover:text-white"
                              >
                                {c.status === 'resolved' ? 'Reopen' : 'Resolve'}
                              </button>
                            </div>
                          </div>
                          {c.quoteText && (
                            <blockquote className="mt-1 border-l-2 border-slate-700 pl-2 font-mono text-[11px] text-slate-400">
                              {c.quoteText}
                            </blockquote>
                          )}
                          <p className="mt-1 text-slate-200">{c.body}</p>
                        </div>
                      ))}
                  </div>
                  <form onSubmit={handleAddComment} className="flex flex-col gap-1.5">
                    <div className="flex gap-1.5">
                      <input
                        type="number"
                        min={1}
                        max={activeDoc.content.split('\n').length}
                        placeholder="Line"
                        value={commentLine}
                        onChange={(e) => {
                          setCommentLine(e.target.value);
                          if (commentError) setCommentError(null);
                        }}
                        className="w-16 rounded-md border border-slate-700 bg-slate-950 px-2 py-1 text-xs"
                      />
                      <input
                        type="text"
                        placeholder="Add a comment anchored to this Git commit..."
                        value={newComment}
                        onChange={(e) => {
                          setNewComment(e.target.value);
                          if (commentError) setCommentError(null);
                        }}
                        className="flex-1 rounded-md border border-slate-700 bg-slate-950 px-2.5 py-1 text-xs"
                      />
                      <button
                        type="submit"
                        className="rounded-md bg-slate-800 px-2.5 py-1 text-xs text-slate-200 hover:bg-slate-700"
                      >
                        Comment
                      </button>
                    </div>
                    {commentError && (
                      <p className="text-[11px] text-rose-400 font-medium">{commentError}</p>
                    )}
                  </form>
                </div>
              </>
            ) : (
              <div className="flex flex-1 flex-col items-center justify-center gap-3 text-sm text-slate-400">
                <FileText className="h-8 w-8 text-slate-600" />
                <p>Select or create a Git-backed Markdown document</p>
              </div>
            )}
          </main>

          {/* Right Discussion & Tasks Pane */}
          <section className={`flex flex-col overflow-hidden bg-slate-950/60 ${
            mobileTab === 'room' ? 'flex-1 md:flex md:col-span-4 lg:col-span-4' : 'hidden md:flex md:col-span-4 lg:col-span-4'
          }`}>
            {activeThreadRoot ? (
              <div className="flex flex-1 flex-col overflow-hidden">
                <div className="flex items-center justify-between border-b border-slate-800 bg-slate-900/80 px-4 py-2.5 text-sm font-medium">
                  <div className="flex items-center gap-2">
                    <MessageSquare className="h-4 w-4 text-indigo-400" />
                    <span>Thread</span>
                    <span className="text-xs text-slate-400">with {activeThreadRoot.senderName}</span>
                  </div>
                  <button
                    type="button"
                    onClick={() => setActiveThreadRoot(null)}
                    className="rounded p-1 text-slate-400 hover:bg-slate-800 hover:text-white"
                  >
                    <X className="h-4 w-4" />
                  </button>
                </div>

                {selectedMessageIds.length > 0 && (
                  <div className="flex items-center justify-between border-b border-indigo-900 bg-indigo-950/80 px-4 py-2 text-xs text-indigo-200">
                    <div className="flex items-center gap-2">
                      <FileText className="h-4 w-4 text-indigo-400" />
                      <span className="font-semibold">{selectedMessageIds.length} message(s) selected</span>
                    </div>
                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        onClick={() => {
                          setDocFromMessagesPath(`docs/${activeRoom?.name ?? 'discussion'}-summary.md`);
                          setDocFromMessagesError(null);
                          setIsDocFromMessagesModalOpen(true);
                        }}
                        className="rounded bg-indigo-600 px-2.5 py-1 font-medium text-white hover:bg-indigo-500"
                      >
                        Create Document
                      </button>
                      <button
                        type="button"
                        onClick={() => setSelectedMessageIds([])}
                        className="rounded border border-indigo-700/60 px-2 py-1 text-indigo-300 hover:bg-indigo-900/50"
                      >
                        Deselect
                      </button>
                    </div>
                  </div>
                )}
                <div className="flex-1 space-y-3 overflow-y-auto p-4">
                  {/* Root message */}
                  <div
                    id={`message-${activeThreadRoot.id}`}
                    className="rounded-lg border border-indigo-700/60 bg-indigo-950/20 p-3 text-sm transition-all"
                  >
                    <div className="flex items-center justify-between text-xs text-slate-400">
                      <span className="font-medium text-indigo-200">
                        {activeThreadRoot.senderName}{' '}
                        {activeThreadRoot.senderKind === 'agent' && (
                          <span className="text-indigo-400">[Agent]</span>
                        )}
                      </span>
                      <span>{new Date(activeThreadRoot.createdAt).toLocaleTimeString()}</span>
                    </div>
                    <p className="mt-1 whitespace-pre-wrap text-slate-200">{activeThreadRoot.body}</p>
                    {((activeThreadRoot.metadata?.materializedDocuments && activeThreadRoot.metadata.materializedDocuments.length > 0) || activeThreadRoot.metadata?.materializedDocument) && (
                      <div className="mt-2 flex flex-wrap gap-1.5">
                        {(activeThreadRoot.metadata.materializedDocuments ?? [activeThreadRoot.metadata.materializedDocument!]).map((docLink) => {
                          const liveDoc = documents.find((d) => d.id === docLink.documentId);
                          const displayPath = liveDoc ? liveDoc.path : docLink.path;
                          return (
                            <button
                              key={docLink.documentId}
                              type="button"
                              onClick={() => handleOpenDocument(docLink.documentId)}
                              className="inline-flex items-center gap-1 rounded border border-indigo-700/60 bg-indigo-950/70 px-2 py-0.5 text-xs font-medium text-indigo-300 hover:bg-indigo-900 hover:text-white transition-colors"
                              title={`Open materialized document: ${displayPath}`}
                            >
                              <FileText className="h-3 w-3" />
                              <span>📄 {displayPath}</span>
                            </button>
                          );
                        })}
                      </div>
                    )}
                  </div>

                  <div className="my-2 flex items-center gap-2 text-xs text-slate-500">
                    <div className="h-px flex-1 bg-slate-800" />
                    <span>
                      Replies ({threadReplies.length})
                    </span>
                    <div className="h-px flex-1 bg-slate-800" />
                  </div>

                  {/* Thread replies (including Agent task replies) */}
                  {threadReplies.map((m) => (
                      <div
                        key={m.id}
                        id={`message-${m.id}`}
                        className="rounded-lg border border-slate-800/80 bg-slate-900/70 p-3 text-sm transition-all"
                      >
                        <div className="flex items-center justify-between text-xs text-slate-400">
                          <span className="font-medium text-slate-200">
                            {m.senderName}{' '}
                            {m.senderKind === 'agent' && (
                              <span className="text-indigo-400">[Agent Task Reply]</span>
                            )}
                          </span>
                          <span>{new Date(m.createdAt).toLocaleTimeString()}</span>
                        </div>
                        <p className="mt-1 whitespace-pre-wrap text-slate-200">{m.body}</p>
                        {((m.metadata?.materializedDocuments && m.metadata.materializedDocuments.length > 0) || m.metadata?.materializedDocument) && (
                          <div className="mt-2 flex flex-wrap gap-1.5">
                            {(m.metadata.materializedDocuments ?? [m.metadata.materializedDocument!]).map((docLink) => {
                              const liveDoc = documents.find((d) => d.id === docLink.documentId);
                              const displayPath = liveDoc ? liveDoc.path : docLink.path;
                              return (
                                <button
                                  key={docLink.documentId}
                                  type="button"
                                  onClick={() => handleOpenDocument(docLink.documentId)}
                                  className="inline-flex items-center gap-1 rounded border border-indigo-700/60 bg-indigo-950/70 px-2 py-0.5 text-xs font-medium text-indigo-300 hover:bg-indigo-900 hover:text-white transition-colors"
                                  title={`Open materialized document: ${displayPath}`}
                                >
                                  <FileText className="h-3 w-3" />
                                  <span>📄 {displayPath}</span>
                                </button>
                              );
                            })}
                          </div>
                        )}
                      </div>
                    ))}
                </div>

                <form onSubmit={handleSendThreadReply} className="border-t border-slate-800 p-3">
                  <div className="flex gap-2">
                    <input
                      type="text"
                      value={threadReplyText}
                      onChange={(e) => setThreadReplyText(e.target.value)}
                      placeholder="Reply in thread..."
                      className="flex-1 rounded-lg border border-slate-700 bg-slate-900 px-3 py-2 text-sm"
                    />
                    <button
                      type="submit"
                      className="rounded-lg bg-indigo-600 px-3 py-2 text-white hover:bg-indigo-500"
                    >
                      <Send className="h-4 w-4" />
                    </button>
                  </div>
                </form>
              </div>
            ) : (
              <>
                <div className="flex items-center justify-between border-b border-slate-800 px-4 py-2.5 text-sm font-medium">
                  <span>#{activeRoom?.name ?? 'room'}</span>
                  {activeRoom && (
                    <button
                      type="button"
                      onClick={handleMarkRoomRead}
                      className="rounded px-2 py-0.5 text-xs text-slate-400 hover:bg-slate-800 hover:text-slate-200"
                    >
                      Mark read
                    </button>
                  )}
                </div>
                {selectedMessageIds.length > 0 && (
                  <div className="flex items-center justify-between border-b border-indigo-900 bg-indigo-950/80 px-4 py-2 text-xs text-indigo-200">
                    <div className="flex items-center gap-2">
                      <FileText className="h-4 w-4 text-indigo-400" />
                      <span className="font-semibold">{selectedMessageIds.length} message(s) selected</span>
                    </div>
                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        onClick={() => {
                          setDocFromMessagesPath(`docs/${activeRoom?.name ?? 'discussion'}-summary.md`);
                          setDocFromMessagesError(null);
                          setIsDocFromMessagesModalOpen(true);
                        }}
                        className="rounded bg-indigo-600 px-2.5 py-1 font-medium text-white hover:bg-indigo-500"
                      >
                        Create Document
                      </button>
                      <button
                        type="button"
                        onClick={() => setSelectedMessageIds([])}
                        className="rounded border border-indigo-700/60 px-2 py-1 text-indigo-300 hover:bg-indigo-900/50"
                      >
                        Deselect
                      </button>
                    </div>
                  </div>
                )}
                <div className="flex-1 space-y-3 overflow-y-auto p-4">
                  {messages.map((m) => {
                    const quoted = m.replyToMessageId
                      ? messages.find((q) => q.id === m.replyToMessageId)
                      : null;
                    const replyCount = messages.filter((r) => r.threadRootId === m.id).length;

                    return (
                      <div
                        key={m.id}
                        id={`message-${m.id}`}
                        className="group rounded-lg border border-slate-800/80 bg-slate-900/70 p-3 text-sm transition"
                      >
                        <div className="flex items-center justify-between text-xs text-slate-400">
                          <label className="flex items-center gap-2 cursor-pointer select-none">
                            <input
                              type="checkbox"
                              checked={selectedMessageIds.includes(m.id)}
                              onChange={() => handleToggleSelectMessage(m.id)}
                              className="h-3.5 w-3.5 rounded border-slate-700 bg-slate-950 text-indigo-600 focus:ring-0 cursor-pointer"
                            />
                            <span className="font-medium text-slate-200">
                              {m.senderName}{' '}
                              {m.senderKind === 'agent' && (
                                <span className="text-indigo-400">[Agent]</span>
                              )}
                            </span>
                          </label>
                          <div className="flex items-center gap-2">
                            <span>{new Date(m.createdAt).toLocaleTimeString()}</span>
                            <div className="flex items-center gap-1 opacity-80 group-hover:opacity-100">
                              <button
                                type="button"
                                onClick={() => setReplyToMessage(m)}
                                title="Quote / Reply"
                                className="rounded p-0.5 text-slate-400 hover:bg-slate-800 hover:text-slate-200"
                              >
                                <Quote className="h-3.5 w-3.5" />
                              </button>
                              <button
                                type="button"
                                onClick={() => setActiveThreadRoot(m)}
                                title="Reply in thread"
                                className="rounded p-0.5 text-slate-400 hover:bg-slate-800 hover:text-slate-200"
                              >
                                <MessageSquare className="h-3.5 w-3.5" />
                              </button>
                            </div>
                          </div>
                        </div>

                        {quoted && (
                          <div className="mt-1.5 rounded border-l-2 border-indigo-500 bg-slate-950/60 px-2 py-1 text-xs text-slate-400">
                            <span className="font-medium text-slate-300">{quoted.senderName}:</span>{' '}
                            <span className="line-clamp-1 italic">{quoted.body}</span>
                          </div>
                        )}

                        <p className="mt-1 whitespace-pre-wrap text-slate-200">{m.body}</p>

                        {((m.metadata?.materializedDocuments && m.metadata.materializedDocuments.length > 0) || m.metadata?.materializedDocument) && (
                          <div className="mt-2 flex flex-wrap gap-1.5">
                            {(m.metadata.materializedDocuments ?? [m.metadata.materializedDocument!]).map((docLink) => {
                              const liveDoc = documents.find((d) => d.id === docLink.documentId);
                              const displayPath = liveDoc ? liveDoc.path : docLink.path;
                              return (
                                <button
                                  key={docLink.documentId}
                                  type="button"
                                  onClick={() => handleOpenDocument(docLink.documentId)}
                                  className="inline-flex items-center gap-1 rounded border border-indigo-700/60 bg-indigo-950/70 px-2 py-0.5 text-xs font-medium text-indigo-300 hover:bg-indigo-900 hover:text-white transition-colors"
                                  title={`Open materialized document: ${displayPath}`}
                                >
                                  <FileText className="h-3 w-3" />
                                  <span>📄 {displayPath}</span>
                                </button>
                              );
                            })}
                          </div>
                        )}

                        {m.metadata?.attachments && m.metadata.attachments.length > 0 && (
                          <div className="mt-2 flex flex-wrap gap-1.5">
                            {m.metadata.attachments.map((att) => (
                              <a
                                key={att.id}
                                href={`/api/v1/workspaces/${m.workspaceId}/attachments/${att.id}`}
                                download={att.filename}
                                className="inline-flex items-center gap-1 rounded border border-slate-700 bg-slate-800/80 px-2 py-0.5 text-xs text-slate-300 hover:bg-slate-700 hover:text-white transition-colors"
                                title={`Download ${att.filename} (${(att.byteSize / 1024).toFixed(1)} KB)`}
                                target="_blank"
                                rel="noopener noreferrer"
                              >
                                <Paperclip className="h-3 w-3" />
                                <span>📎 {att.filename}</span>
                                <span className="text-[10px] text-slate-400">
                                  ({(att.byteSize / 1024).toFixed(1)} KB)
                                </span>
                              </a>
                            ))}
                          </div>
                        )}

                        {replyCount > 0 && (
                          <div className="mt-2 border-t border-slate-800/60 pt-1">
                            <button
                              type="button"
                              onClick={() => setActiveThreadRoot(m)}
                              className="inline-flex items-center gap-1 text-xs text-indigo-400 hover:underline"
                            >
                              <MessageSquare className="h-3 w-3" />
                              {replyCount} {replyCount === 1 ? 'reply' : 'replies'}
                            </button>
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>

                {tasks.length > 0 && (
                  <div className="max-h-36 overflow-y-auto border-t border-slate-800 bg-slate-900/60 px-4 py-2">
                    <div className="mb-1 text-[11px] font-semibold uppercase tracking-wider text-slate-400">
                      Agent Tasks
                    </div>
                    {tasks.slice(0, 4).map((t) => (
                      <div key={t.id} className="flex items-center justify-between py-1 text-xs">
                        <span className="truncate pr-2 text-slate-300">
                          [{t.status}] {t.progressMessage ?? t.instruction}
                        </span>
                        {(t.status === 'queued' || t.status === 'running') && (
                          <button
                            type="button"
                            onClick={() => api.cancelTask(activeWs.id, t.id)}
                            className="text-rose-400 hover:underline"
                          >
                            Cancel
                          </button>
                        )}
                      </div>
                    ))}
                  </div>
                )}

                <form onSubmit={handleSendMessage} className="border-t border-slate-800 p-3 space-y-2">
                  {replyToMessage && (
                    <div className="flex items-center justify-between rounded-md border border-indigo-800/60 bg-indigo-950/50 px-3 py-1.5 text-xs text-indigo-200">
                      <div className="flex items-center gap-1.5 truncate">
                        <Quote className="h-3.5 w-3.5 shrink-0 text-indigo-400" />
                        <span>
                          Replying to <strong>{replyToMessage.senderName}</strong>:
                        </span>
                        <span className="truncate italic text-slate-300">"{replyToMessage.body}"</span>
                      </div>
                      <button
                        type="button"
                        onClick={() => setReplyToMessage(null)}
                        className="text-slate-400 hover:text-white"
                      >
                        <X className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  )}

                  {agents.length > 0 && (
                    <select
                      value={mentionAgentId}
                      onChange={(e) => setMentionAgentId(e.target.value)}
                      className="w-full rounded-md border border-slate-800 bg-slate-900 px-2 py-1 text-xs text-slate-300"
                    >
                      <option value="">No Agent mention</option>
                      {agents.map((a) => (
                        <option key={a.id} value={a.id}>
                          Dispatch task to @{a.name}
                        </option>
                      ))}
                    </select>
                  )}
                  {pendingAttachments.length > 0 && (
                    <div className="flex flex-wrap gap-1.5 pt-1">
                      {pendingAttachments.map((att) => (
                        <div
                          key={att.id}
                          className="inline-flex items-center gap-1 rounded border border-indigo-700/60 bg-indigo-950/60 px-2 py-0.5 text-xs text-indigo-300"
                        >
                          <Paperclip className="h-3 w-3" />
                          <span>{att.filename}</span>
                          <span className="text-[10px] text-slate-400">
                            ({(att.byteSize / 1024).toFixed(1)} KB)
                          </span>
                          <button
                            type="button"
                            onClick={() => setPendingAttachments((prev) => prev.filter((p) => p.id !== att.id))}
                            className="ml-1 text-slate-400 hover:text-white"
                          >
                            <X className="h-3 w-3" />
                          </button>
                        </div>
                      ))}
                    </div>
                  )}
                  <div className="flex gap-2">
                    <input
                      type="file"
                      ref={fileInputRef}
                      onChange={handleAttachFile}
                      className="hidden"
                    />
                    <button
                      type="button"
                      onClick={() => fileInputRef.current?.click()}
                      className="rounded-lg border border-slate-700 bg-slate-900 px-2.5 py-2 text-slate-300 hover:bg-slate-800 hover:text-white transition-colors"
                      title="Attach file (up to 5 MiB)"
                    >
                      <Paperclip className="h-4 w-4" />
                    </button>
                    <input
                      type="text"
                      value={newMessage}
                      onChange={(e) => setNewMessage(e.target.value)}
                      placeholder="Write a message..."
                      className="flex-1 rounded-lg border border-slate-700 bg-slate-900 px-3 py-2 text-sm"
                    />
                    <button
                      type="submit"
                      className="rounded-lg bg-indigo-600 px-3 py-2 text-white hover:bg-indigo-500"
                    >
                      <Send className="h-4 w-4" />
                    </button>
                  </div>
                </form>
              </>
            )}
          </section>
        </div>

        {/* Mobile Bottom Navigation Bar */}
        <nav className="flex md:hidden items-center justify-around border-t border-slate-800 bg-slate-900 px-4 py-2 shrink-0">
          <button
            type="button"
            onClick={() => setMobileTab('room')}
            className={`flex items-center gap-1.5 py-1 px-3 text-xs font-medium rounded-lg ${
              mobileTab === 'room' ? 'text-indigo-400 bg-indigo-950/60' : 'text-slate-400 hover:text-slate-200'
            }`}
          >
            <MessageSquare className="h-4 w-4" />
            <span>#{activeRoom?.name ?? 'Room'}</span>
          </button>
          <button
            type="button"
            onClick={() => setMobileTab('document')}
            className={`flex items-center gap-1.5 py-1 px-3 text-xs font-medium rounded-lg ${
              mobileTab === 'document' ? 'text-indigo-400 bg-indigo-950/60' : 'text-slate-400 hover:text-slate-200'
            }`}
          >
            <FileText className="h-4 w-4" />
            <span className="truncate max-w-[120px]">{activeDoc?.path ? activeDoc.path.split('/').pop() : 'Document'}</span>
          </button>
        </nav>
      </>
      )}
      {isMoveModalOpen && activeDoc && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4">
          <div className="w-full max-w-md rounded-xl border border-slate-800 bg-slate-900 p-5 shadow-2xl">
            <div className="flex items-center justify-between border-b border-slate-800 pb-3">
              <h3 className="text-sm font-semibold text-slate-100 flex items-center gap-2">
                <FolderInput className="h-4 w-4 text-indigo-400" />
                Rename or Move Document
              </h3>
              <button
                type="button"
                onClick={() => setIsMoveModalOpen(false)}
                className="text-slate-400 hover:text-slate-200"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <div className="mt-4 space-y-3">
              <div>
                <label className="block text-xs font-medium text-slate-400 mb-1">
                  Document Path in Bare Git Repository
                </label>
                <input
                  type="text"
                  value={moveNewPath}
                  onChange={(e) => setMoveNewPath(e.target.value)}
                  className="w-full rounded-md border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-slate-100 focus:border-indigo-500 focus:outline-none"
                  placeholder="docs/example.md"
                />
                <p className="mt-1 text-[11px] text-slate-500">
                  Stable document UUID, open proposals, and anchored comments are preserved across moves.
                </p>
              </div>
              {moveError && (
                <div className="rounded bg-rose-950/60 p-2 text-xs text-rose-300">
                  {moveError}
                </div>
              )}
            </div>
            <div className="mt-5 flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setIsMoveModalOpen(false)}
                className="rounded-lg border border-slate-700 px-3 py-1.5 text-xs text-slate-300 hover:bg-slate-800"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={handleMoveDocument}
                disabled={!moveNewPath.trim() || moveNewPath.trim() === activeDoc.path}
                className="rounded-lg bg-indigo-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-indigo-500 disabled:opacity-50"
              >
                Move Document
              </button>
            </div>
          </div>
        </div>
      )}
      {isDocFromMessagesModalOpen && activeWs && activeRoom && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4">
          <div className="w-full max-w-md rounded-xl border border-slate-800 bg-slate-900 p-5 shadow-2xl">
            <div className="flex items-center justify-between border-b border-slate-800 pb-3">
              <h3 className="text-sm font-semibold text-slate-100 flex items-center gap-2">
                <FileText className="h-4 w-4 text-indigo-400" />
                Create Document from Messages
              </h3>
              <button
                type="button"
                onClick={() => setIsDocFromMessagesModalOpen(false)}
                className="text-slate-400 hover:text-slate-200"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <div className="mt-4 space-y-3">
              <p className="text-xs text-slate-300">
                Materialize {selectedMessageIds.length} message(s) from <span className="font-semibold text-white">#{activeRoom.name}</span> into a Git-backed Markdown document.
              </p>
              <div>
                <label className="block text-xs font-medium text-slate-400 mb-1">
                  Document Path (.md)
                </label>
                <input
                  type="text"
                  value={docFromMessagesPath}
                  onChange={(e) => setDocFromMessagesPath(e.target.value)}
                  className="w-full rounded-md border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-slate-100 focus:border-indigo-500 focus:outline-none"
                  placeholder="docs/meeting-notes.md"
                />
              </div>
              {docFromMessagesError && (
                <div className="rounded bg-rose-950/60 p-2 text-xs text-rose-300">
                  {docFromMessagesError}
                </div>
              )}
            </div>
            <div className="mt-5 flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setIsDocFromMessagesModalOpen(false)}
                className="rounded-lg border border-slate-700 px-3 py-1.5 text-xs text-slate-300 hover:bg-slate-800"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={handleCreateDocFromMessages}
                disabled={!docFromMessagesPath.trim()}
                className="rounded-lg bg-indigo-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-indigo-500 disabled:opacity-50"
              >
                Create Document
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Global Quick Search Modal */}
      <SearchDialog
        isOpen={isSearchOpen}
        onClose={() => setIsSearchOpen(false)}
        workspaceId={activeWs?.id}
        onSelectMessage={handleSelectSearchMessage}
        onSelectDocument={handleSelectSearchDocument}
      />

      {/* Workspace Audit Log Modal */}
      <AuditLogDialog
        isOpen={isAuditLogOpen}
        onClose={() => setIsAuditLogOpen(false)}
        workspaceId={activeWs?.id}
      />

      {/* Outbound Webhooks Modal */}
      <WebhooksDialog
        isOpen={isWebhooksOpen}
        onClose={() => setIsWebhooksOpen(false)}
        workspaceId={activeWs?.id}
      />
    </div>
  );
}

