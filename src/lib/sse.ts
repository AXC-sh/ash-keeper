import { EventEmitter } from 'node:events';

// In-process event bus. Phase 2 wires up the /api/events SSE endpoint here.
export const sseEmitter = new EventEmitter();

export function broadcastMessage(payload: unknown) {
  sseEmitter.emit('message', payload);
}
