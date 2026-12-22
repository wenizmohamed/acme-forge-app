/**
 * Multi-provider OpenAI-compatible router for Forge resolvers.
 * Rovo agent actions themselves use Atlassian's hosted Rovo LLM.
 * This helper is only for optional brief synthesis. Every call has an
 * 8 second timeout and a deterministic workspace-graph fallback so a
 * dead or quota-limited key never blanks a screen.
 */

const TIMEOUT_MS = 8000;

export const PROVIDERS = {
  xai: {
    label: 'xAI Grok',
    baseUrl: 'https://api.x.ai/v1/chat/completions',
    model: 'grok-3-mini'
  },
  openrouter: {
    label: 'OpenRouter',
    baseUrl: 'https://openrouter.ai/api/v1/chat/completions',
    model: 'openai/gpt-4o-mini'
  },
  dashscope: {
    label: 'Alibaba DashScope',
    baseUrl: 'https://dashscope-intl.aliyuncs.com/compatible-mode/v1/chat/completions',
    model: 'qwen-plus'
  },
  gemini: {
    label: 'Google Gemini',
    baseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai/chat/completions',
    model: 'gemini-2.5-flash'
  }
};

export function readRouterConfig(env = process.env) {
  const provider = String(env.LLM_PROVIDER || '').trim().toLowerCase();
  const preset = PROVIDERS[provider] || null;
  const apiKey = String(env.LLM_API_KEY || '').trim();
  const baseUrl = String(env.LLM_BASE_URL || preset?.baseUrl || '').trim();
  const model = String(env.LLM_MODEL || preset?.model || '').trim();
  return {
    provider: provider || (preset ? provider : 'unset'),
    label: preset?.label || (baseUrl ? 'OpenAI-compatible' : 'unset'),
    apiKey,
    baseUrl,
    model,
    configured: Boolean(apiKey && baseUrl && model)
  };
}

function textOf(value) {
  if (value == null) return '';
  if (typeof value === 'string') return value;
  if (typeof value === 'number') return String(value);
  return '';
}

export function synthesizeWorkspaceBrief(graph = {}) {
  const issues = Array.isArray(graph.issues) ? graph.issues : [];
  const pages = Array.isArray(graph.pages) ? graph.pages : [];
  const blocked = issues.filter((issue) => issue.blocked || /block/i.test(textOf(issue.status)));
  const overdue = issues.filter((issue) => issue.overdue);
  const high = issues.filter((issue) => /high|highest|critical/i.test(textOf(issue.priority)));
  const lines = [];

  if (!issues.length && !pages.length) {
    lines.push('This site has no Jira issues or Confluence pages yet. Seed a live sample project before judging decisions.');
  } else {
    lines.push(
      `Workspace has ${issues.length} Jira issue${issues.length === 1 ? '' : 's'} and ${pages.length} Confluence page${pages.length === 1 ? '' : 's'}.`
    );
  }
  if (blocked.length) {
    lines.push(
      `${blocked.length} item${blocked.length === 1 ? ' is' : 's are'} blocked: ${blocked
        .slice(0, 3)
        .map((issue) => issue.key)
        .join(', ')}.`
    );
  }
  if (overdue.length) {
    lines.push(
      `${overdue.length} item${overdue.length === 1 ? ' is' : 's are'} past due: ${overdue
        .slice(0, 3)
        .map((issue) => `${issue.key} (${issue.dueDate})`)
        .join(', ')}.`
    );
  }
  if (high.length) {
    lines.push(
      `High-priority work: ${high
        .slice(0, 4)
        .map((issue) => `${issue.key} ${issue.summary}`)
        .join('; ')}.`
    );
  }
  if (pages.length) {
    lines.push(
      `Strategy pages on file: ${pages
        .slice(0, 3)
        .map((page) => page.title)
        .join('; ')}.`
    );
  }
  lines.push('Brief built from Jira and Confluence fields. No external model was required.');
  return lines.join(' ');
}

export async function completeWithFallback({ prompt, graph, fetchImpl = globalThis.fetch, env = process.env, now = Date.now } = {}) {
  const config = readRouterConfig(env);
  const fallback = synthesizeWorkspaceBrief(graph);
  if (!config.configured || typeof fetchImpl !== 'function') {
    return {
      ok: true,
      source: 'workspace-graph',
      provider: config.provider,
      model: null,
      text: fallback,
      reason: config.configured ? 'fetch-unavailable' : 'llm-not-configured'
    };
  }

  const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
  const timer = controller
    ? setTimeout(() => controller.abort(), TIMEOUT_MS)
    : null;
  const started = now();

  try {
    const response = await fetchImpl(config.baseUrl, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${config.apiKey}`,
        'Content-Type': 'application/json',
        Accept: 'application/json'
      },
      body: JSON.stringify({
        model: config.model,
        temperature: 0.2,
        max_tokens: 280,
        messages: [
          {
            role: 'system',
            content:
              'You write a short executive risk brief from real Jira and Confluence fields. No invented metrics. No brand names that are not in the input.'
          },
          { role: 'user', content: String(prompt || fallback).slice(0, 6000) }
        ]
      }),
      signal: controller?.signal
    });
    const elapsedMs = now() - started;
    const data = await response.json().catch(() => ({}));
    const text = data?.choices?.[0]?.message?.content;
    if (!response.ok || !text) {
      return {
        ok: true,
        source: 'workspace-graph',
        provider: config.provider,
        model: config.model,
        text: fallback,
        reason: `llm-http-${response.status}`,
        elapsedMs
      };
    }
    return {
      ok: true,
      source: 'llm',
      provider: config.provider,
      model: config.model,
      text: String(text).trim(),
      elapsedMs
    };
  } catch (error) {
    const aborted = error?.name === 'AbortError';
    return {
      ok: true,
      source: 'workspace-graph',
      provider: config.provider,
      model: config.model,
      text: fallback,
      reason: aborted ? 'llm-timeout-8s' : 'llm-error',
      elapsedMs: now() - started
    };
  } finally {
    if (timer) clearTimeout(timer);
  }
}
