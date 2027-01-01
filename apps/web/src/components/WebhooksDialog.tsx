import { useEffect, useState } from 'react';
import {
  AlertCircle,
  CheckCircle,
  Globe,
  Key,
  Loader2,
  Plus,
  Send,
  Trash2,
  Webhook,
  X,
} from 'lucide-react';
import type { CreateWebhookSubscriptionInput, WebhookSubscription } from '@didadi/protocol';
import { api } from '../api.js';

export interface WebhooksDialogProps {
  isOpen: boolean;
  onClose: () => void;
  workspaceId?: string;
}

const AVAILABLE_EVENTS = [
  { id: '*', label: 'All events (*)' },
  { id: 'message.created', label: 'Messages (message.created)' },
  { id: 'proposal.created', label: 'Proposals submitted (proposal.created)' },
  { id: 'proposal.accepted', label: 'Proposals accepted (proposal.accepted)' },
  { id: 'proposal.rejected', label: 'Proposals rejected (proposal.rejected)' },
  { id: 'document.save', label: 'Document saves (document.save)' },
  { id: 'document.move', label: 'Document moves (document.move)' },
  { id: 'agent.register', label: 'Agent registration (agent.register)' },
  { id: 'grant.issue', label: 'Grant issued (grant.issue)' },
  { id: 'task.create', label: 'Task created (task.create)' },
];

export function WebhooksDialog({ isOpen, onClose, workspaceId }: WebhooksDialogProps) {
  const [webhooks, setWebhooks] = useState<WebhookSubscription[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Form state
  const [showForm, setShowForm] = useState(false);
  const [url, setUrl] = useState('');
  const [description, setDescription] = useState('');
  const [secret, setSecret] = useState('');
  const [selectedEvents, setSelectedEvents] = useState<string[]>(['*']);
  const [submitting, setSubmitting] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);

  // Testing state
  const [testingId, setTestingId] = useState<string | null>(null);
  const [testResults, setTestResults] = useState<
    Record<string, { ok: boolean; status?: number; error?: string }>
  >({});

  const fetchWebhooks = () => {
    if (!workspaceId) return;
    setLoading(true);
    setError(null);
    api
      .listWebhooks(workspaceId)
      .then((res) => {
        setWebhooks(res.webhooks || []);
        setLoading(false);
      })
      .catch((err) => {
        setError(err instanceof Error ? err.message : 'Failed to load webhooks');
        setLoading(false);
      });
  };

  useEffect(() => {
    if (isOpen && workspaceId) {
      fetchWebhooks();
    } else {
      setWebhooks([]);
      setError(null);
      setShowForm(false);
      setTestResults({});
    }
  }, [isOpen, workspaceId]);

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

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!workspaceId) return;
    setFormError(null);

    const trimmedUrl = url.trim();
    if (!trimmedUrl) {
      setFormError('Webhook endpoint URL is required.');
      return;
    }
    try {
      new URL(trimmedUrl);
    } catch {
      setFormError('Invalid URL. Must be an absolute HTTP or HTTPS URL.');
      return;
    }

    if (selectedEvents.length === 0) {
      setFormError('Select at least one event subscription.');
      return;
    }

    if (secret && (secret.length < 16 || secret.length > 128)) {
      setFormError('HMAC secret must be between 16 and 128 characters.');
      return;
    }

    setSubmitting(true);
    const input: CreateWebhookSubscriptionInput = {
      url: trimmedUrl,
      description: description.trim() || undefined,
      events: selectedEvents,
      secret: secret.trim() || undefined,
    };

    try {
      const res = await api.createWebhook(workspaceId, input);
      setWebhooks((prev) => [res.webhook, ...prev]);
      setShowForm(false);
      setUrl('');
      setDescription('');
      setSecret('');
      setSelectedEvents(['*']);
    } catch (err) {
      setFormError(err instanceof Error ? err.message : 'Failed to create webhook');
    } finally {
      setSubmitting(false);
    }
  };

  const handleDelete = async (webhookId: string) => {
    if (!workspaceId) return;
    try {
      await api.deleteWebhook(workspaceId, webhookId);
      setWebhooks((prev) => prev.filter((w) => w.id !== webhookId));
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to delete webhook');
    }
  };

  const handleTest = async (webhookId: string) => {
    if (!workspaceId) return;
    setTestingId(webhookId);
    try {
      const res = await api.testWebhook(workspaceId, webhookId);
      setTestResults((prev) => ({
        ...prev,
        [webhookId]: { ok: res.ok, status: res.status, error: res.error },
      }));
    } catch (err) {
      setTestResults((prev) => ({
        ...prev,
        [webhookId]: { ok: false, error: err instanceof Error ? err.message : 'Ping failed' },
      }));
    } finally {
      setTestingId(null);
    }
  };

  const toggleEvent = (eventId: string) => {
    if (eventId === '*') {
      setSelectedEvents(['*']);
      return;
    }
    let updated = selectedEvents.filter((ev) => ev !== '*');
    if (updated.includes(eventId)) {
      updated = updated.filter((ev) => ev !== eventId);
      if (updated.length === 0) updated = ['*'];
    } else {
      updated.push(eventId);
    }
    setSelectedEvents(updated);
  };

  if (!isOpen) return null;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 backdrop-blur-xs p-4">
      <div
        className="relative flex max-h-[85vh] w-full max-w-3xl flex-col rounded-xl border border-slate-700 bg-slate-900 shadow-2xl"
        role="dialog"
        aria-modal="true"
        aria-label="Workspace Webhooks"
      >
        {/* Header */}
        <div className="flex items-center justify-between border-b border-slate-800 px-5 py-3.5">
          <div className="flex items-center gap-2.5">
            <div className="rounded-lg bg-emerald-950/80 p-2 text-emerald-400 border border-emerald-800/50">
              <Webhook className="h-5 w-5" />
            </div>
            <div>
              <h2 className="text-base font-semibold text-slate-100">Outbound Webhooks</h2>
              <p className="text-xs text-slate-400">
                Dispatch real-time workspace events with optional HMAC SHA-256 signatures.
              </p>
            </div>
          </div>
          <div className="flex items-center gap-2">
            {!showForm && (
              <button
                type="button"
                onClick={() => setShowForm(true)}
                className="inline-flex items-center gap-1.5 rounded-md bg-emerald-600 px-2.5 py-1 text-xs font-medium text-white hover:bg-emerald-500 transition"
              >
                <Plus className="h-3.5 w-3.5" />
                Add Webhook
              </button>
            )}
            <button
              type="button"
              onClick={onClose}
              className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-800 hover:text-slate-200 transition"
              aria-label="Close dialog"
            >
              <X className="h-5 w-5" />
            </button>
          </div>
        </div>

        {/* Content Body */}
        <div className="flex-1 overflow-y-auto p-5 space-y-4">
          {error && (
            <div className="rounded-lg border border-red-900/50 bg-red-950/30 p-3 text-xs text-red-300 flex items-center gap-2">
              <AlertCircle className="h-4 w-4 shrink-0" />
              <span>{error}</span>
            </div>
          )}

          {/* Create Form */}
          {showForm && (
            <form onSubmit={handleCreate} className="rounded-lg border border-slate-700 bg-slate-800/50 p-4 space-y-3">
              <div className="flex items-center justify-between border-b border-slate-700/60 pb-2">
                <h3 className="text-xs font-semibold uppercase tracking-wider text-slate-200">New Webhook Subscription</h3>
                <button
                  type="button"
                  onClick={() => setShowForm(false)}
                  className="text-xs text-slate-400 hover:text-slate-200"
                >
                  Cancel
                </button>
              </div>

              {formError && (
                <div className="rounded border border-red-800 bg-red-950/50 p-2 text-xs text-red-300">
                  {formError}
                </div>
              )}

              <div>
                <label className="block text-xs font-medium text-slate-300 mb-1">
                  Payload URL <span className="text-red-400">*</span>
                </label>
                <input
                  type="url"
                  required
                  placeholder="https://api.example.com/webhooks/didadi"
                  value={url}
                  onChange={(e) => setUrl(e.target.value)}
                  className="w-full rounded border border-slate-700 bg-slate-900 px-3 py-1.5 text-xs text-slate-100 placeholder-slate-500 focus:border-emerald-500 focus:outline-hidden"
                />
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-300 mb-1">Description (optional)</label>
                <input
                  type="text"
                  placeholder="e.g. CI pipeline or team Slack bridge"
                  value={description}
                  onChange={(e) => setDescription(e.target.value)}
                  className="w-full rounded border border-slate-700 bg-slate-900 px-3 py-1.5 text-xs text-slate-100 placeholder-slate-500 focus:border-emerald-500 focus:outline-hidden"
                />
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-300 mb-1">
                  HMAC Secret (optional, 16–128 chars)
                </label>
                <input
                  type="password"
                  placeholder="Secret for X-Didadi-Signature HMAC SHA-256 header"
                  value={secret}
                  onChange={(e) => setSecret(e.target.value)}
                  className="w-full rounded border border-slate-700 bg-slate-900 px-3 py-1.5 text-xs text-slate-100 placeholder-slate-500 focus:border-emerald-500 focus:outline-hidden"
                />
                <p className="mt-1 text-[11px] text-slate-500">
                  When set, deliveries will include an HMAC SHA-256 signature in the <code className="text-slate-400">X-Didadi-Signature</code> header.
                </p>
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-300 mb-1.5">Subscribed Events</label>
                <div className="grid grid-cols-2 gap-1.5 sm:grid-cols-2">
                  {AVAILABLE_EVENTS.map((ev) => {
                    const isChecked = selectedEvents.includes(ev.id);
                    return (
                      <button
                        type="button"
                        key={ev.id}
                        onClick={() => toggleEvent(ev.id)}
                        className={`flex items-center gap-2 rounded border px-2.5 py-1.5 text-left text-xs transition ${
                          isChecked
                            ? 'border-emerald-600 bg-emerald-950/50 text-emerald-300'
                            : 'border-slate-700 bg-slate-900/60 text-slate-400 hover:border-slate-600'
                        }`}
                      >
                        <span className={`h-2 w-2 rounded-full ${isChecked ? 'bg-emerald-400' : 'bg-slate-600'}`} />
                        <span className="truncate">{ev.label}</span>
                      </button>
                    );
                  })}
                </div>
              </div>

              <div className="flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setShowForm(false)}
                  className="rounded px-3 py-1.5 text-xs text-slate-400 hover:bg-slate-700"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={submitting}
                  className="inline-flex items-center gap-1.5 rounded bg-emerald-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-emerald-500 disabled:opacity-50"
                >
                  {submitting ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Plus className="h-3.5 w-3.5" />}
                  Save Webhook
                </button>
              </div>
            </form>
          )}

          {/* List Webhooks */}
          {loading ? (
            <div className="flex items-center justify-center py-12 text-slate-400">
              <Loader2 className="h-6 w-6 animate-spin text-emerald-400" />
            </div>
          ) : webhooks.length === 0 ? (
            <div className="rounded-xl border border-slate-800 bg-slate-950/40 p-8 text-center">
              <Globe className="mx-auto h-8 w-8 text-slate-600" />
              <h3 className="mt-2 text-sm font-medium text-slate-300">No Webhook Subscriptions</h3>
              <p className="mt-1 text-xs text-slate-500 max-w-sm mx-auto">
                No outbound webhooks configured for this workspace yet. Add a webhook URL to receive real-time notifications for messages, document saves, and proposals.
              </p>
            </div>
          ) : (
            <div className="space-y-3">
              {webhooks.map((sub) => {
                const testResult = testResults[sub.id];
                const isTesting = testingId === sub.id;

                return (
                  <div
                    key={sub.id}
                    className="flex flex-col gap-2 rounded-lg border border-slate-800 bg-slate-950/50 p-3.5 transition hover:border-slate-700"
                  >
                    <div className="flex items-start justify-between gap-3">
                      <div className="space-y-1 min-w-0">
                        <div className="flex items-center gap-2 flex-wrap">
                          <span className="font-mono text-xs font-semibold text-slate-100 break-all">{sub.url}</span>
                          {sub.hasSecret && (
                            <span className="inline-flex items-center gap-1 rounded bg-amber-950/60 px-1.5 py-0.5 text-[10px] text-amber-300 border border-amber-800/40">
                              <Key className="h-2.5 w-2.5" />
                              HMAC SHA-256
                            </span>
                          )}
                          <span className="rounded bg-emerald-950/60 px-1.5 py-0.5 text-[10px] text-emerald-300 border border-emerald-800/40">
                            Active
                          </span>
                        </div>
                        {sub.description && <p className="text-xs text-slate-400">{sub.description}</p>}
                      </div>

                      <div className="flex items-center gap-1.5 shrink-0">
                        <button
                          type="button"
                          onClick={() => handleTest(sub.id)}
                          disabled={isTesting}
                          className="inline-flex items-center gap-1 rounded border border-slate-700 bg-slate-800 px-2 py-1 text-xs text-slate-300 hover:border-slate-500 hover:text-white transition disabled:opacity-50"
                          title="Send ping event to test reachability"
                        >
                          {isTesting ? (
                            <Loader2 className="h-3 w-3 animate-spin text-emerald-400" />
                          ) : (
                            <Send className="h-3 w-3 text-emerald-400" />
                          )}
                          <span>Test</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => handleDelete(sub.id)}
                          className="rounded p-1 text-slate-500 hover:bg-slate-800 hover:text-red-400 transition"
                          title="Delete webhook"
                          aria-label="Delete webhook"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      </div>
                    </div>

                    {/* Events Tags */}
                    <div className="flex items-center gap-1.5 flex-wrap pt-1">
                      <span className="text-[11px] text-slate-500">Events:</span>
                      {sub.events.map((ev) => (
                        <span
                          key={ev}
                          className="rounded bg-slate-800 px-1.5 py-0.5 font-mono text-[10px] text-slate-300"
                        >
                          {ev}
                        </span>
                      ))}
                    </div>

                    {/* Test result feedback banner */}
                    {testResult && (
                      <div
                        className={`mt-1 flex items-center gap-2 rounded px-2.5 py-1 text-xs ${
                          testResult.ok
                            ? 'bg-emerald-950/40 text-emerald-300 border border-emerald-900/50'
                            : 'bg-red-950/40 text-red-300 border border-red-900/50'
                        }`}
                      >
                        {testResult.ok ? (
                          <CheckCircle className="h-3.5 w-3.5 text-emerald-400 shrink-0" />
                        ) : (
                          <AlertCircle className="h-3.5 w-3.5 text-red-400 shrink-0" />
                        )}
                        <span>
                          {testResult.ok
                            ? `Test payload successfully delivered (HTTP ${testResult.status ?? 200})`
                            : `Test failed: ${testResult.error || 'Server responded with error'}`}
                        </span>
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </div>

        {/* Footer */}
        <div className="flex items-center justify-between border-t border-slate-800 bg-slate-950/40 px-5 py-2.5 text-xs text-slate-500">
          <span>{webhooks.length} webhook{webhooks.length === 1 ? '' : 's'} configured</span>
          <button
            type="button"
            onClick={onClose}
            className="rounded bg-slate-800 px-3 py-1 text-xs text-slate-300 hover:bg-slate-700"
          >
            Close
          </button>
        </div>
      </div>
    </div>
  );
}
