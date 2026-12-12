import type { RealtimeEvent } from '@didadi/protocol';

export interface SocketLike {
  readyState: number;
  send(data: string): void;
}

const WS_OPEN = 1;

/**
 * Workspace-scoped WebSocket fan-out hub.
 */
export class RealtimeHub {
  private readonly rooms = new Map<string, Set<SocketLike>>();

  subscribe(workspaceId: string, socket: SocketLike): () => void {
    let set = this.rooms.get(workspaceId);
    if (!set) {
      set = new Set();
      this.rooms.set(workspaceId, set);
    }
    set.add(socket);

    return () => {
      const current = this.rooms.get(workspaceId);
      if (!current) return;
      current.delete(socket);
      if (current.size === 0) {
        this.rooms.delete(workspaceId);
      }
    };
  }

  publish(event: RealtimeEvent): void {
    const sockets = this.rooms.get(event.workspaceId);
    if (!sockets || sockets.size === 0) return;
    const payload = JSON.stringify(event);
    for (const socket of sockets) {
      if (socket.readyState === WS_OPEN) {
        socket.send(payload);
      }
    }
  }
}
