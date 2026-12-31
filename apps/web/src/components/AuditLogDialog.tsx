import { useEffect, useState } from 'react';
import {
  Bot,
  ChevronDown,
  ChevronRight,
  Filter,
  Loader2,
  RefreshCw,
  Shield,
  User,
  X,
} from 'lucide-react';
import type { AuditEvent, MemberKind } from '@didadi/protocol';
import { api } from '../api.js';

export interface AuditLogDialogProps {
  isOpen: boolean;
  onClose: () => void;
  workspaceId?: string;
}

export function AuditLogDialog({ isOpen, onClose, workspaceId }: AuditLogDialogProps) {
  const [events, setEvents] = useState<AuditEvent[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [actorKindFilter, setActorKindFilter] = useState<'all' | MemberKind>('all');
  const [actionFilter, setActionFilter] = useState<string>('all');
  const [expandedId, setExpandedId] = useState<string | null>(null);

  const fetchEvents = () => {
    if (!workspaceId) return;
    setLoading(true);
    setError(null);

    const query: { action?: string; actorKind?: MemberKind; limit: number } = { limit: 100 };
    if (actionFilter !== 'all') {
      query.action = actionFilter;
    }
    if (actorKindFilter !== 'all') {
      query.actorKind = actorKindFilter;
    }

    api
      .listAuditEvents(workspaceId, query)
      .then((res) => {
        setEvents(res.events || []);
        setLoading(false);
      })
      .catch((err) => {
        setError(err instanceof Error ? err.message : 'Failed to load audit events');
        setLoading(false);
      });
  };

  useEffect(() => {
    if (isOpen && workspaceId) {
      fetchEvents();
    } else {
      setEvents([]);
      setError(null);
      setExpandedId(null);
    }
  }, [isOpen, workspaceId, actorKindFilter, actionFilter]);

  // Handle escape key
  useEffect(() => {
    if (!isOpen) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        onClose();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [isOpen, onClose]);

  if (!isOpen) return null;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 backdrop-blur-xs p-4">
      <div
        className="relative flex max-h-[85vh] w-full max-w-3xl flex-col rounded-xl border border-slate-700 bg-slate-900 shadow-2xl"
        role="dialog"
        aria-modal="true"
        aria-label="Workspace Audit Log"
      >
        {/* Header */}
        <div className="flex items-center justify-between border-b border-slate-800 px-5 py-3.5">
          <div className="flex items-center gap-2.5">
            <div className="rounded-lg bg-indigo-950/80 p-2 text-indigo-400 border border-indigo-800/50">
              <Shield className="h-5 w-5" />
            </div>
            <div>
              <h2 className="text-base font-semibold text-slate-100">Workspace Audit Log</h2>
              <p className="text-xs text-slate-400">
                Traceable ledger of member, agent, document, and repository activities.
              </p>
            </div>
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={fetchEvents}
              disabled={loading}
              className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-800 hover:text-slate-200"
              title="Refresh audit log"
            >
              <RefreshCw className={`h-4 w-4 ${loading ? 'animate-spin' : ''}`} />
            </button>
            <button
              type="button"
              onClick={onClose}
              className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-800 hover:text-slate-200"
              title="Close dialog (Esc)"
            >
              <X className="h-5 w-5" />
            </button>
          </div>
        </div>

        {/* Filters */}
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-800/80 bg-slate-950/40 px-5 py-2.5 text-xs">
          <div className="flex items-center gap-2">
            <Filter className="h-3.5 w-3.5 text-slate-500" />
            <span className="text-slate-400 font-medium">Actor:</span>
            <div className="flex gap-1">
              {(['all', 'human', 'agent'] as const).map((kind) => (
                <button
                  key={kind}
                  type="button"
                  onClick={() => setActorKindFilter(kind)}
                  className={`rounded px-2 py-0.5 capitalize transition-colors ${
                    actorKindFilter === kind
                      ? 'bg-indigo-600 text-white font-medium'
                      : 'bg-slate-800 text-slate-300 hover:bg-slate-700'
                  }`}
                >
                  {kind}
                </button>
              ))}
            </div>
          </div>

          <div className="flex items-center gap-2">
            <span className="text-slate-400 font-medium">Action:</span>
            <select
              value={actionFilter}
              onChange={(e) => setActionFilter(e.target.value)}
              className="rounded border border-slate-700 bg-slate-800 px-2 py-1 text-slate-200 text-xs focus:border-indigo-500 focus:outline-hidden"
            >
              <option value="all">All Actions</option>
              <option value="workspace.created">workspace.created</option>
              <option value="workspace.create">workspace.create</option>
              <option value="agent.registered">agent.registered</option>
              <option value="agent.revoke">agent.revoke</option>
              <option value="agent.token_rotated">agent.token_rotated</option>
              <option value="grant.issue">grant.issue</option>
              <option value="grant.created">grant.created</option>
              <option value="grant.revoke">grant.revoke</option>

              <option value="proposal.submitted">proposal.submitted</option>
              <option value="proposal.accepted">proposal.accepted</option>
              <option value="proposal.accept">proposal.accept</option>
              <option value="proposal.rejected">proposal.rejected</option>
              <option value="proposal.reject">proposal.reject</option>
              <option value="task.cancel">task.cancel</option>
              <option value="repo.bind">repo.bind</option>
              <option value="repo.delete">repo.delete</option>
            </select>
          </div>
        </div>

        {/* Content list */}
        <div className="flex-1 overflow-y-auto p-4 space-y-2">
          {loading && events.length === 0 && (
            <div className="flex flex-col items-center justify-center py-12 text-slate-400 gap-2">
              <Loader2 className="h-6 w-6 animate-spin text-indigo-400" />
              <p className="text-xs">Loading audit events...</p>
            </div>
          )}

          {error && (
            <div className="rounded-lg border border-rose-800/60 bg-rose-950/40 p-3 text-xs text-rose-300">
              {error}
            </div>
          )}

          {!loading && !error && events.length === 0 && (
            <div className="flex flex-col items-center justify-center py-12 text-slate-500 text-xs text-center">
              <p>No audit events match the selected filters.</p>
            </div>
          )}

          {events.map((event) => {
            const isExpanded = expandedId === event.id;
            const hasDetails = event.details && Object.keys(event.details).length > 0;

            return (
              <div
                key={event.id}
                className="group rounded-lg border border-slate-800 bg-slate-900/60 p-3 text-xs transition-colors hover:border-slate-700"
              >
                <div className="flex items-start justify-between gap-3">
                  <div className="flex items-center gap-2.5">
                    <span
                      className={`flex h-6 w-6 items-center justify-center rounded-full text-xs ${
                        event.actorKind === 'agent'
                          ? 'bg-purple-950/80 text-purple-300 border border-purple-800/60'
                          : 'bg-emerald-950/80 text-emerald-300 border border-emerald-800/60'
                      }`}
                      title={`Actor: ${event.actorKind}`}
                    >
                      {event.actorKind === 'agent' ? (
                        <Bot className="h-3.5 w-3.5" />
                      ) : (
                        <User className="h-3.5 w-3.5" />
                      )}
                    </span>

                    <div>
                      <div className="flex items-center gap-2">
                        <span className="font-mono font-semibold text-slate-200">
                          {event.action}
                        </span>
                        <span className="rounded bg-slate-800 px-1.5 py-0.5 text-[10px] text-slate-400">
                          {event.targetType}:{event.targetId.slice(0, 8)}
                        </span>
                      </div>
                      <div className="text-[11px] text-slate-500 mt-0.5">
                        by {event.actorKind} ({event.actorId.slice(0, 8)})
                      </div>
                    </div>
                  </div>

                  <div className="flex items-center gap-2">
                    <span className="text-[11px] text-slate-500">
                      {new Date(event.createdAt).toLocaleString()}
                    </span>
                    {hasDetails && (
                      <button
                        type="button"
                        onClick={() => setExpandedId(isExpanded ? null : event.id)}
                        className="rounded p-1 text-slate-400 hover:bg-slate-800 hover:text-slate-200"
                        title={isExpanded ? 'Collapse details' : 'Expand details'}
                      >
                        {isExpanded ? (
                          <ChevronDown className="h-3.5 w-3.5" />
                        ) : (
                          <ChevronRight className="h-3.5 w-3.5" />
                        )}
                      </button>
                    )}
                  </div>
                </div>

                {/* Details view */}
                {isExpanded && hasDetails && (
                  <div className="mt-2.5 rounded border border-slate-800 bg-slate-950 p-2 font-mono text-[11px] text-slate-300 overflow-x-auto">
                    <pre>{JSON.stringify(event.details, null, 2)}</pre>
                  </div>
                )}
              </div>
            );
          })}
        </div>

        {/* Footer */}
        <div className="flex items-center justify-between border-t border-slate-800 bg-slate-950/40 px-5 py-2.5 text-xs text-slate-500">
          <span>{events.length} event{events.length === 1 ? '' : 's'} recorded</span>
          <button
            type="button"
            onClick={onClose}
            className="rounded bg-slate-800 px-3 py-1 font-medium text-slate-300 hover:bg-slate-700"
          >
            Close
          </button>
        </div>
      </div>
    </div>
  );
}
