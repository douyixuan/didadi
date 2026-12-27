import React, { useEffect, useRef, useState } from 'react';
import { FileText, Hash, Loader2, MessageSquare, Search, X } from 'lucide-react';
import type { DocumentSearchResult, MessageSearchResult, SearchResults, SearchScope } from '@didadi/protocol';
import { api } from '../api.js';

export interface SearchDialogProps {
  isOpen: boolean;
  onClose: () => void;
  workspaceId?: string;
  onSelectMessage: (roomId: string, messageId: string, threadRootId?: string | null) => void;
  onSelectDocument: (docId: string, lineNumber?: number | null) => void;
}

type CombinedSearchResult =
  | (MessageSearchResult & { itemType: 'message' })
  | (DocumentSearchResult & { itemType: 'document' });

export function SearchDialog({
  isOpen,
  onClose,
  workspaceId,
  onSelectMessage,
  onSelectDocument,
}: SearchDialogProps) {
  const [query, setQuery] = useState('');
  const [scope, setScope] = useState<SearchScope>('all');
  const [results, setResults] = useState<SearchResults | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [selectedIndex, setSelectedIndex] = useState(0);

  const inputRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);

  // Focus input when dialog opens
  useEffect(() => {
    if (isOpen) {
      setTimeout(() => {
        inputRef.current?.focus();
        inputRef.current?.select();
      }, 50);
      setSelectedIndex(0);
    } else {
      setQuery('');
      setResults(null);
      setError(null);
      setSelectedIndex(0);
    }
  }, [isOpen]);

  // Execute search when query or scope changes
  useEffect(() => {
    if (!isOpen || !workspaceId) return;
    const trimmed = query.trim();
    if (!trimmed) {
      setResults(null);
      setLoading(false);
      setError(null);
      return;
    }

    let active = true;
    setLoading(true);
    setError(null);

    const timer = setTimeout(() => {
      api
        .search(workspaceId, trimmed, scope)
        .then((data) => {
          if (active) {
            setResults(data);
            setLoading(false);
            setSelectedIndex(0);
          }
        })
        .catch((err) => {
          if (active) {
            setError(err instanceof Error ? err.message : 'Search failed');
            setLoading(false);
          }
        });
    }, 150);

    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [isOpen, workspaceId, query, scope]);

  if (!isOpen) return null;

  const combinedItems: CombinedSearchResult[] = [
    ...(results?.messages.map((m) => ({ ...m, itemType: 'message' as const })) ?? []),
    ...(results?.documents.map((d) => ({ ...d, itemType: 'document' as const })) ?? []),
  ];

  function handleSelectResult(item: CombinedSearchResult) {
    if (item.itemType === 'message') {
      onSelectMessage(item.roomId, item.messageId, item.threadRootId);
    } else {
      onSelectDocument(item.documentId, item.lineNumber);
    }
    onClose();
  }

  function handleKeyDown(e: React.KeyboardEvent) {
    if (e.key === 'Escape') {
      e.preventDefault();
      onClose();
      return;
    }

    if (combinedItems.length === 0) return;

    if (e.key === 'ArrowDown') {
      e.preventDefault();
      setSelectedIndex((prev) => (prev + 1) % combinedItems.length);
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      setSelectedIndex((prev) => (prev - 1 + combinedItems.length) % combinedItems.length);
    } else if (e.key === 'Enter') {
      e.preventDefault();
      const selected = combinedItems[selectedIndex];
      if (selected) {
        handleSelectResult(selected);
      }
    }
  }

  function renderHighlightedSnippet(text: string, highlight: string) {
    if (!highlight.trim()) return text;
    const escaped = highlight.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const regex = new RegExp(`(${escaped})`, 'gi');
    const parts = text.split(regex);

    return (
      <>
        {parts.map((part, i) =>
          part.toLowerCase() === highlight.toLowerCase() ? (
            <mark
              key={i}
              className="rounded bg-amber-400/30 px-0.5 text-amber-200 font-medium"
            >
              {part}
            </mark>
          ) : (
            <span key={i}>{part}</span>
          ),
        )}
      </>
    );
  }

  function formatDate(iso: string) {
    try {
      const d = new Date(iso);
      return d.toLocaleDateString([], { month: 'short', day: 'numeric' }) + ' ' + d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
    } catch {
      return iso;
    }
  }

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Search Workspace"
      className="fixed inset-0 z-50 flex items-start justify-center bg-black/60 p-4 pt-16 sm:pt-24 backdrop-blur-sm"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
      onKeyDown={handleKeyDown}
    >
      <div className="flex w-full max-w-2xl flex-col rounded-xl border border-slate-700 bg-slate-900 shadow-2xl shadow-black/80 overflow-hidden">
        {/* Search Input Bar */}
        <div className="flex items-center gap-3 border-b border-slate-800 px-4 py-3">
          <Search className="h-5 w-5 text-slate-400" />
          <input
            ref={inputRef}
            type="text"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search messages and Git documents... (Type to search)"
            className="flex-1 bg-transparent text-sm text-slate-100 placeholder:text-slate-500 focus:outline-none"
            aria-label="Search query"
          />
          {loading && <Loader2 className="h-4 w-4 animate-spin text-indigo-400" />}
          {query && !loading && (
            <button
              type="button"
              onClick={() => setQuery('')}
              className="rounded p-1 text-slate-400 hover:text-slate-200"
              title="Clear input"
            >
              <X className="h-4 w-4" />
            </button>
          )}
          <button
            type="button"
            onClick={onClose}
            className="rounded px-1.5 py-0.5 text-xs text-slate-400 hover:bg-slate-800 hover:text-slate-200 font-mono"
            title="Close dialog (Escape)"
          >
            ESC
          </button>
        </div>

        {/* Scope Filters */}
        <div className="flex items-center justify-between border-b border-slate-800 bg-slate-950/60 px-4 py-2 text-xs">
          <div className="flex items-center gap-1.5">
            <span className="text-slate-400 font-medium mr-1">Scope:</span>
            {(['all', 'messages', 'documents'] as const).map((s) => (
              <button
                key={s}
                type="button"
                onClick={() => setScope(s)}
                className={`rounded-md px-2.5 py-1 capitalize transition ${
                  scope === s
                    ? 'bg-indigo-600 text-white font-medium'
                    : 'bg-slate-800 text-slate-400 hover:bg-slate-700 hover:text-slate-200'
                }`}
              >
                {s}
              </button>
            ))}
          </div>
          {results && (
            <span className="text-slate-500">
              {results.total} {results.total === 1 ? 'match' : 'matches'} found
            </span>
          )}
        </div>

        {/* Results List */}
        <div
          ref={listRef}
          className="max-h-96 overflow-y-auto divide-y divide-slate-800/60 p-1"
        >
          {error && (
            <div className="p-4 text-center text-xs text-rose-400">
              {error}
            </div>
          )}

          {!query.trim() && !loading && (
            <div className="p-8 text-center text-xs text-slate-500">
              Type keywords above to search across room chat messages and Git-backed Markdown files.
            </div>
          )}

          {query.trim() && !loading && combinedItems.length === 0 && !error && (
            <div className="p-8 text-center text-xs text-slate-500">
              No results found for &ldquo;<span className="text-slate-300 font-medium">{query.trim()}</span>&rdquo;.
            </div>
          )}

          {combinedItems.map((item, idx) => {
            const isSelected = idx === selectedIndex;
            if (item.itemType === 'message') {
              return (
                <div
                  key={`msg-${item.messageId}`}
                  role="button"
                  tabIndex={0}
                  onClick={() => handleSelectResult(item)}
                  onMouseEnter={() => setSelectedIndex(idx)}
                  className={`flex flex-col gap-1 rounded-lg p-3 cursor-pointer transition ${
                    isSelected ? 'bg-indigo-600/20 ring-1 ring-indigo-500/50' : 'hover:bg-slate-800/60'
                  }`}
                >
                  <div className="flex items-center justify-between text-xs">
                    <span className="flex items-center gap-1.5 font-medium text-indigo-300">
                      <MessageSquare className="h-3.5 w-3.5" />
                      <span>{item.senderName}</span>
                      {item.threadRootId && (
                        <span className="rounded bg-indigo-950/80 px-1.5 py-0.5 text-[10px] text-indigo-300 font-normal border border-indigo-700/50">
                          Thread Reply
                        </span>
                      )}
                    </span>
                    <span className="text-slate-500">{formatDate(item.createdAt)}</span>
                  </div>
                  <div className="text-xs text-slate-300 font-sans leading-relaxed line-clamp-2">
                    {renderHighlightedSnippet(item.snippet, query.trim())}
                  </div>
                </div>
              );
            }

            return (
              <div
                key={`doc-${item.documentId}-${item.lineNumber ?? 'none'}`}
                role="button"
                tabIndex={0}
                onClick={() => handleSelectResult(item)}
                onMouseEnter={() => setSelectedIndex(idx)}
                className={`flex flex-col gap-1 rounded-lg p-3 cursor-pointer transition ${
                  isSelected ? 'bg-indigo-600/20 ring-1 ring-indigo-500/50' : 'hover:bg-slate-800/60'
                }`}
              >
                <div className="flex items-center justify-between text-xs">
                  <span className="flex items-center gap-1.5 font-medium text-emerald-300 font-mono">
                    <FileText className="h-3.5 w-3.5" />
                    <span>{item.path}</span>
                    {item.lineNumber && (
                      <span className="text-slate-400 font-sans font-normal text-[11px]">
                        (Line {item.lineNumber})
                      </span>
                    )}
                  </span>
                  <div className="flex items-center gap-2">
                    <span className="rounded bg-slate-800 px-1.5 py-0.5 font-mono text-[10px] text-slate-400">
                      {item.commitSha.slice(0, 8)}
                    </span>
                    <span className="text-slate-500 text-[11px]">{formatDate(item.updatedAt)}</span>
                  </div>
                </div>
                <div className="text-xs text-slate-300 font-sans leading-relaxed line-clamp-2">
                  {renderHighlightedSnippet(item.snippet, query.trim())}
                </div>
              </div>
            );
          })}
        </div>

        {/* Footer shortcuts info */}
        <div className="flex items-center justify-between border-t border-slate-800 bg-slate-950 px-4 py-2 text-[11px] text-slate-500">
          <div className="flex items-center gap-3">
            <span>
              <kbd className="rounded bg-slate-800 px-1 py-0.5 font-mono text-slate-400">↑↓</kbd> Navigate
            </span>
            <span>
              <kbd className="rounded bg-slate-800 px-1 py-0.5 font-mono text-slate-400">↵</kbd> Select
            </span>
            <span>
              <kbd className="rounded bg-slate-800 px-1 py-0.5 font-mono text-slate-400">ESC</kbd> Close
            </span>
          </div>
          <span>Didadi Quick Search</span>
        </div>
      </div>
    </div>
  );
}
