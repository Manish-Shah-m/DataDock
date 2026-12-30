import { getAdapter, recordHealth, type ConnectionRow } from "./connections";
import { explainDbError } from "./errors";

/**
 * Per-connection change hub feeding Server-Sent Events.
 * Each provider uses the best mechanism that is honestly available:
 *   MongoDB      → Change Streams when the deployment supports them, otherwise polling
 *   PostgreSQL   → polling the transaction-id counter (no triggers are installed on user databases)
 *   MySQL/Maria  → polling global Com_insert/update/delete/replace status counters
 * Changes made through DataDock itself are broadcast instantly.
 */

export interface HubEvent {
  type: "hello" | "change" | "health";
  data: Record<string, unknown>;
}
type Listener = (e: HubEvent) => void;

interface Hub {
  row: ConnectionRow;
  listeners: Set<Listener>;
  mechanism: string;
  poll?: NodeJS.Timeout;
  health?: NodeJS.Timeout;
  stopWatch?: () => Promise<void>;
  lastFp: string | null;
  rebaseline: boolean;
  lastHealth?: HubEvent;
  debounce?: NodeJS.Timeout;
  closeTimer?: NodeJS.Timeout;
}

const g = globalThis as typeof globalThis & { __ddHubs?: Map<string, Hub> };
const hubs = (g.__ddHubs ??= new Map<string, Hub>());

const POLL_MS = 4000;
const HEALTH_MS = 15_000;

function emit(h: Hub, e: HubEvent) {
  for (const l of h.listeners) {
    try {
      l(e);
    } catch {}
  }
}

function emitChange(h: Hub, source: string, extra: Record<string, unknown> = {}) {
  if (h.debounce) clearTimeout(h.debounce);
  h.debounce = setTimeout(() => emit(h, { type: "change", data: { source, at: new Date().toISOString(), ...extra } }), 250);
}

async function startHub(h: Hub) {
  const provider = h.row.provider;
  try {
    const adapter = await getAdapter(h.row);
    const stop = adapter.watch ? await adapter.watch(() => emitChange(h, "change-stream")) : null;
    if (stop) {
      h.stopWatch = stop;
      h.mechanism = "MongoDB Change Streams (push)";
    } else {
      h.mechanism =
        provider === "postgres"
          ? "Polling the PostgreSQL transaction counter every 4s (external writes are detected within a few seconds; no triggers are installed)"
          : provider === "mongodb"
            ? "Polling server counters every 4s (Change Streams need a replica set or Atlas)"
            : "Polling server write counters every 4s (binlog streaming is not used)";
      h.poll = setInterval(async () => {
        try {
          const fp = await (await getAdapter(h.row)).fingerprint();
          if (h.rebaseline || h.lastFp === null) {
            h.lastFp = fp;
            h.rebaseline = false;
            return;
          }
          if (fp !== h.lastFp) {
            h.lastFp = fp;
            emitChange(h, "external");
          }
        } catch {
          /* health loop reports connectivity */
        }
      }, POLL_MS);
      h.poll.unref?.();
    }
  } catch (e) {
    h.mechanism = "unavailable";
    emit(h, { type: "health", data: { status: "error", error: explainDbError(e).message } });
  }
  const beat = async () => {
    try {
      const ms = await (await getAdapter(h.row)).ping();
      const ev: HubEvent = { type: "health", data: { status: "connected", latencyMs: ms, at: new Date().toISOString() } };
      h.lastHealth = ev;
      emit(h, ev);
      void recordHealth(h.row.id, { ok: true, latencyMs: ms }).catch(() => {});
    } catch (e) {
      const msg = explainDbError(e).message;
      const ev: HubEvent = { type: "health", data: { status: "error", error: msg, at: new Date().toISOString() } };
      h.lastHealth = ev;
      emit(h, ev);
      void recordHealth(h.row.id, { ok: false, error: msg }).catch(() => {});
    }
  };
  void beat();
  h.health = setInterval(beat, HEALTH_MS);
  h.health.unref?.();
  emit(h, { type: "hello", data: { mechanism: h.mechanism, provider } });
}

async function stopHub(id: string) {
  const h = hubs.get(id);
  if (!h) return;
  hubs.delete(id);
  if (h.poll) clearInterval(h.poll);
  if (h.health) clearInterval(h.health);
  if (h.debounce) clearTimeout(h.debounce);
  await h.stopWatch?.().catch(() => {});
}

export function subscribe(row: ConnectionRow, listener: Listener): () => void {
  let h = hubs.get(row.id);
  if (!h) {
    h = { row, listeners: new Set(), mechanism: "starting", lastFp: null, rebaseline: false };
    hubs.set(row.id, h);
    void startHub(h);
  } else {
    h.row = row;
    if (h.closeTimer) clearTimeout(h.closeTimer);
    listener({ type: "hello", data: { mechanism: h.mechanism, provider: row.provider } });
    if (h.lastHealth) listener(h.lastHealth);
  }
  h.listeners.add(listener);
  const hub = h;
  return () => {
    hub.listeners.delete(listener);
    if (hub.listeners.size === 0) hub.closeTimer = setTimeout(() => void stopHub(row.id), 30_000);
  };
}

/** Called after DataDock itself mutates data so every open view refreshes immediately. */
export function publishChange(connectionId: string, source: "datadock", meta: Record<string, unknown> = {}) {
  const h = hubs.get(connectionId);
  if (!h) return;
  h.rebaseline = true;
  emit(h, { type: "change", data: { source, at: new Date().toISOString(), ...meta } });
}

export function stopAllFor(connectionId: string) {
  void stopHub(connectionId);
}
