import { useEffect, useState } from 'react';
import {
  Bot,
  Check,
  FileText,
  GitCommitHorizontal,
  GitPullRequest,
  Hash,
  LogOut,
  MessageSquare,
  Plus,
  Quote,
  Save,
  Send,
  X,
} from 'lucide-react';
import type {
  Agent,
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
  const [activeThreadRoot, setActiveThreadRoot] = useState<Message | null>(null);
  const [threadReplyText, setThreadReplyText] = useState('');
  const [threadReplies, setThreadReplies] = useState<Message[]>([]);
  const [unreadCounts, setUnreadCounts] = useState<Record<string, number>>({});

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
    if (!activeWs || !activeRoom) return;
    const wsId = activeWs.id;
    const roomId = activeRoom.id;
    api.listMessages(wsId, roomId).then((r) => setMessages(r.messages));
    api.markRoomRead(wsId, roomId).then(() => {
      setUnreadCounts((prev) => ({ ...prev, [roomId]: 0 }));
    }).catch(console.error);
  }, [activeWs, activeRoom]);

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
    const { document } = await api.createDocument(
      activeWs.id,
      path,
      `# ${path.replace(/\.md$/, '')}\n\n`,
      activeRoom?.id,
    );
    setActiveDoc(document);
    setDraft(document.content);
    const { revisions } = await api.documentHistory(activeWs.id, document.id);
    setHistory(revisions);
  }

  async function handleEnterGuestMode() {
    setError(null);
    setGuestMode(true);
    setGuest(true);
    const { user: u } = await api.me();
    setUser(u);
  }

  async function handleOpenDocument(doc: DocumentSummary, explicitWsId?: string) {
    const wsId = explicitWsId ?? activeWs?.id;
    if (!wsId) return;
    const [{ document }, { revisions }, { comments: docComments }] = await Promise.all([
      api.readDocument(wsId, doc.id),
      api.documentHistory(wsId, doc.id),
      api.listDocumentComments(wsId, doc.id),
    ]);
    setActiveDoc(document);
    setHistory(revisions);
    setComments(docComments);
    setConflictDetails(null);

    const savedDraft = user ? loadDraft(user.id, wsId, doc.id) : null;
    if (savedDraft && savedDraft.content !== document.content) {
      setPendingDraft(savedDraft);
      setDraft(document.content);
    } else {
      setPendingDraft(null);
      setDraft(document.content);
    }
  }

  function handleDraftChange(value: string) {
    setDraft(value);
    if (user && activeWs && activeDoc) {
      saveDraft(user.id, activeWs.id, activeDoc.id, value, activeDoc.headBlob);
    }
  }

  async function handleAddComment(e: React.FormEvent) {
    e.preventDefault();
    if (!activeWs || !activeDoc || !newComment.trim()) return;
    const parsedLine = commentLine.trim() ? Number.parseInt(commentLine.trim(), 10) : undefined;
    const lineStart = parsedLine && Number.isFinite(parsedLine) && parsedLine > 0 ? parsedLine : undefined;
    await api.createDocumentComment(activeWs.id, activeDoc.id, newComment.trim(), {
      lineStart,
      lineEnd: lineStart,
    });
    setNewComment('');
    setCommentLine('');
  }

  async function handleSaveDocument() {
    if (!activeWs || !activeDoc) return;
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

  async function handleSendMessage(e: React.FormEvent) {
    e.preventDefault();
    if (!activeWs || !activeRoom || !newMessage.trim()) return;
    const mentions = mentionAgentId ? [mentionAgentId] : [];
    await api.sendMessage(
      activeWs.id,
      activeRoom.id,
      newMessage.trim(),
      mentions,
      replyToMessage ? { replyToMessageId: replyToMessage.id } : undefined,
    );
    setNewMessage('');
    setMentionAgentId('');
    setReplyToMessage(null);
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
                resetGuestState();
                window.location.reload();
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
        <div className="grid flex-1 grid-cols-12 overflow-hidden">
          {/* Left Navigation */}
          <aside className="col-span-3 flex flex-col gap-5 overflow-y-auto border-r border-slate-800 bg-slate-900/60 p-4">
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
          <main className="col-span-5 flex flex-col overflow-hidden border-r border-slate-800">
            {activeDoc ? (
              <>
                <div className="flex items-center justify-between border-b border-slate-800 px-4 py-2.5">
                  <div>
                    <div className="text-sm font-medium">{activeDoc.path}</div>
                    <div className="flex items-center gap-1.5 text-xs text-slate-400">
                      <GitCommitHorizontal className="h-3.5 w-3.5" />
                      <code>{activeDoc.headCommit.slice(0, 8)}</code>
                      <span>· {history.length} commits</span>
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={handleSaveDocument}
                    className="inline-flex items-center gap-1.5 rounded-lg bg-indigo-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-indigo-500"
                  >
                    <Save className="h-3.5 w-3.5" /> Save to Git
                  </button>
                </div>
                {statusNotice && (
                  <div className="bg-indigo-950/60 px-4 py-1.5 text-xs text-indigo-200">{statusNotice}</div>
                )}
                {error && <div className="bg-rose-950/70 px-4 py-1.5 text-xs text-rose-200">{error}</div>}
                {pendingDraft && (
                  <div className="flex items-center justify-between border-b border-amber-600/40 bg-amber-950/40 px-4 py-2 text-xs text-amber-200">
                    <div className="flex items-center gap-2">
                      <span className="font-semibold">Unsaved Draft:</span>
                      <span>Recovered local changes from {new Date(pendingDraft.savedAt).toLocaleTimeString()}</span>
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
                <textarea
                  value={draft}
                  onChange={(e) => handleDraftChange(e.target.value)}
                  className="flex-1 resize-none bg-slate-950 p-4 font-mono text-sm leading-relaxed text-slate-100 focus:outline-none"
                />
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
                  <form onSubmit={handleAddComment} className="flex gap-1.5">
                    <input
                      type="number"
                      min={1}
                      placeholder="Line"
                      value={commentLine}
                      onChange={(e) => setCommentLine(e.target.value)}
                      className="w-16 rounded-md border border-slate-700 bg-slate-950 px-2 py-1 text-xs"
                    />
                    <input
                      type="text"
                      placeholder="Add a comment anchored to this Git commit..."
                      value={newComment}
                      onChange={(e) => setNewComment(e.target.value)}
                      className="flex-1 rounded-md border border-slate-700 bg-slate-950 px-2.5 py-1 text-xs"
                    />
                    <button
                      type="submit"
                      className="rounded-md bg-slate-800 px-2.5 py-1 text-xs text-slate-200 hover:bg-slate-700"
                    >
                      Comment
                    </button>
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
          <section className="col-span-4 flex flex-col overflow-hidden bg-slate-950/60">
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

                <div className="flex-1 space-y-3 overflow-y-auto p-4">
                  {/* Root message */}
                  <div className="rounded-lg border border-indigo-700/60 bg-indigo-950/20 p-3 text-sm">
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
                        className="rounded-lg border border-slate-800/80 bg-slate-900/70 p-3 text-sm"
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
                <div className="flex-1 space-y-3 overflow-y-auto p-4">
                  {messages.map((m) => {
                    const quoted = m.replyToMessageId
                      ? messages.find((q) => q.id === m.replyToMessageId)
                      : null;
                    const replyCount = messages.filter((r) => r.threadRootId === m.id).length;

                    return (
                      <div
                        key={m.id}
                        className="group rounded-lg border border-slate-800/80 bg-slate-900/70 p-3 text-sm"
                      >
                        <div className="flex items-center justify-between text-xs text-slate-400">
                          <span className="font-medium text-slate-200">
                            {m.senderName}{' '}
                            {m.senderKind === 'agent' && (
                              <span className="text-indigo-400">[Agent]</span>
                            )}
                          </span>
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
                  <div className="flex gap-2">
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
      )}
    </div>
  );
}
