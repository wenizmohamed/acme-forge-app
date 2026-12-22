/**
 * Persistent Forge Key-Value Store (@forge/kvs) wrapper for:
 *  - Decision Audit Log (`acme:decision-audit-log`)
 *  - Decision Card Status Map (`acme:decision-states`)
 *  - Workspace Integration Config (`acme:workspace-config`)
 *
 * Accepts an injectable `store` parameter for deterministic unit testing
 * while defaulting to real `@forge/kvs` in the Forge runtime.
 */

import { kvs } from '@forge/kvs';

export const KVS_KEYS = {
  AUDIT_LOG: 'decisions:audit-log',
  DECISION_STATES: 'decisions:card-states',
  WORKSPACE_CONFIG: 'decisions:workspace-config',
  CARD_CACHE: 'decisions:card-cache'
};

const MAX_AUDIT_ENTRIES = 100;

export async function getWorkspaceConfig(store = kvs) {
  const saved = await store.get(KVS_KEYS.WORKSPACE_CONFIG);
  return {
    projectKey: saved?.projectKey || '',
    spaceId: saved?.spaceId || '',
    decisionLogPageId: saved?.decisionLogPageId || '',
    defaultIssueType: saved?.defaultIssueType || 'Task',
    seededAt: saved?.seededAt || null,
    updatedAt: saved?.updatedAt || null
  };
}

export async function saveWorkspaceConfig(patch, store = kvs) {
  const current = await getWorkspaceConfig(store);
  const next = {
    projectKey: String(patch?.projectKey ?? current.projectKey ?? '').trim().toUpperCase(),
    spaceId: String(patch?.spaceId ?? current.spaceId ?? '').trim(),
    decisionLogPageId: String(patch?.decisionLogPageId ?? current.decisionLogPageId ?? '').trim(),
    defaultIssueType: String(patch?.defaultIssueType ?? current.defaultIssueType ?? 'Task').trim() || 'Task',
    seededAt: patch?.seededAt ?? current.seededAt ?? null,
    updatedAt: new Date().toISOString()
  };
  await store.set(KVS_KEYS.WORKSPACE_CONFIG, next);
  return next;
}

export async function getAuditLog(store = kvs, { limit = 25 } = {}) {
  const raw = await store.get(KVS_KEYS.AUDIT_LOG);
  const stored = Array.isArray(raw) ? raw : [];
  return stored.slice(0, Math.max(1, Math.min(Number(limit) || 25, MAX_AUDIT_ENTRIES)));
}

export async function appendAuditEntry(entry, store = kvs) {
  const raw = await store.get(KVS_KEYS.AUDIT_LOG);
  const existing = Array.isArray(raw) ? raw : [];
  const deduped = existing.filter((item) => item.id !== entry.id);
  const next = [entry, ...deduped].slice(0, MAX_AUDIT_ENTRIES);
  await store.set(KVS_KEYS.AUDIT_LOG, next);
  return next;
}

export async function getDecisionStates(store = kvs) {
  const raw = await store.get(KVS_KEYS.DECISION_STATES);
  return raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
}

export async function getCardCache(store = kvs) {
  const raw = await store.get(KVS_KEYS.CARD_CACHE);
  return raw && typeof raw === 'object' ? raw : { cards: [], savedAt: null };
}

export async function saveCardCache(cards, store = kvs) {
  const next = { cards: Array.isArray(cards) ? cards : [], savedAt: new Date().toISOString() };
  await store.set(KVS_KEYS.CARD_CACHE, next);
  return next;
}

export async function saveDecisionState(cardId, state, store = kvs) {
  const states = await getDecisionStates(store);
  const next = {
    ...states,
    [cardId]: {
      ...state,
      cardId,
      updatedAt: state.updatedAt || new Date().toISOString()
    }
  };
  await store.set(KVS_KEYS.DECISION_STATES, next);
  return next[cardId];
}

/**
 * Helper for tests & preview adapters: in-memory KVS implementation matching `@forge/kvs`.
 */
export function createMemoryStore(initialData = {}) {
  const map = new Map(Object.entries(initialData));
  return {
    async get(key) {
      return map.has(key) ? structuredClone(map.get(key)) : undefined;
    },
    async set(key, value) {
      map.set(key, structuredClone(value));
    },
    async delete(key) {
      map.delete(key);
    },
    _dump() {
      return Object.fromEntries(map.entries());
    }
  };
}
