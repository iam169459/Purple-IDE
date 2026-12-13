import { app, safeStorage, BrowserWindow } from 'electron';
import path from 'path';
import fs from 'fs';
import type { NativeToolCall } from '../toolParser.js';
import { toOpenAITools, toAnthropicTools } from '../toolParser.js';

function parseOpenAIToolCalls(raw: any): NativeToolCall[] | undefined {
  if (!Array.isArray(raw) || raw.length === 0) return undefined;
  const calls = raw
    .filter((tc: any) => tc?.function?.name)
    .map((tc: any) => ({
      name: tc.function.name as string,
      arguments: safeParseArgs(tc.function.arguments ?? '{}'),
    }));
  return calls.length ? calls : undefined;
}

function parseAnthropicContent(content: any): NativeToolCall[] | undefined {
  if (!Array.isArray(content)) return undefined;
  const calls = content
    .filter((c: any) => c?.type === 'tool_use' && c?.name)
    .map((c: any) => ({ name: c.name as string, arguments: (c.input ?? {}) as Record<string, unknown> }));
  return calls.length ? calls : undefined;
}

function safeParseArgs(json: string): Record<string, unknown> {
  try {
    return JSON.parse(json);
  } catch {
    return {};
  }
}

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

export type ProviderType =
  | 'gemini' | 'groq' | 'openrouter' | 'ollama'
  | 'openai' | 'anthropic' | 'mistral' | 'deepseek' | 'together' | 'xai'
  | 'lmstudio' | 'llamacpp' | 'vllm';

export interface ProviderConfig {
  id: string;
  name: string;
  baseUrl: string;
  model: string;
  type: ProviderType;
  priority: number;
  maxRetries: number;
  keyRequired: boolean;
  contextWindow: number;
  enabled: boolean;
}

export interface ChatMessage {
  role: 'system' | 'user' | 'assistant';
  content: string;
}

export interface ChatOptions {
  temperature?: number;
  maxTokens?: number;
  model?: string;
  signal?: AbortSignal;
  /** Tool names exposed via the provider's native function-calling channel. */
  tools?: string[];
}

export interface ChatResult {
  content: string;
  provider: string;
  model: string;
  usage?: { promptTokens?: number; completionTokens?: number };
  /** Tool calls returned through the provider's native channel (if any). */
  toolCalls?: NativeToolCall[];
}

export interface StreamCallbacks {
  onDelta?: (delta: string, full: string) => void;
  shouldAbort?: () => boolean;
}

const RETRYABLE_STATUS = new Set([408, 429, 500, 502, 503, 504]);
const COOLDOWN_MS = 60_000;
const CONNECT_TIMEOUT_MS = 30_000;
const STREAM_IDLE_TIMEOUT_MS = 120_000;

// ---------------------------------------------------------------------------
// Router
// ---------------------------------------------------------------------------

export class ModelRouter {
  private providers: ProviderConfig[] = [
    {
      id: 'gemini', name: 'Google Gemini', baseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai',
      model: 'gemini-2.0-flash', type: 'gemini', priority: 1, maxRetries: 2,
      keyRequired: true, contextWindow: 1_000_000, enabled: true,
    },
    {
      id: 'groq', name: 'Groq', baseUrl: 'https://api.groq.com/openai/v1',
      model: 'llama-3.3-70b-versatile', type: 'groq', priority: 2, maxRetries: 2,
      keyRequired: true, contextWindow: 128_000, enabled: true,
    },
    {
      id: 'openrouter', name: 'OpenRouter Free', baseUrl: 'https://openrouter.ai/api/v1',
      model: 'deepseek/deepseek-chat-v3-0324:free', type: 'openrouter', priority: 3, maxRetries: 2,
      keyRequired: true, contextWindow: 64_000, enabled: true,
    },
    {
      id: 'ollama', name: 'Ollama (Local)', baseUrl: 'http://localhost:11434/v1',
      model: 'qwen2.5-coder:7b', type: 'ollama', priority: 4, maxRetries: 1,
      keyRequired: false, contextWindow: 32_000, enabled: true,
    },
    {
      id: 'openai', name: 'OpenAI', baseUrl: 'https://api.openai.com/v1',
      model: 'gpt-4o-mini', type: 'openai', priority: 5, maxRetries: 2,
      keyRequired: true, contextWindow: 128_000, enabled: true,
    },
    {
      id: 'anthropic', name: 'Anthropic Claude', baseUrl: 'https://api.anthropic.com/v1',
      model: 'claude-sonnet-4-20250514', type: 'anthropic', priority: 6, maxRetries: 2,
      keyRequired: true, contextWindow: 200_000, enabled: true,
    },
    {
      id: 'mistral', name: 'Mistral AI', baseUrl: 'https://api.mistral.ai/v1',
      model: 'mistral-large-latest', type: 'mistral', priority: 7, maxRetries: 2,
      keyRequired: true, contextWindow: 128_000, enabled: true,
    },
    {
      id: 'deepseek', name: 'DeepSeek', baseUrl: 'https://api.deepseek.com/v1',
      model: 'deepseek-chat', type: 'deepseek', priority: 8, maxRetries: 2,
      keyRequired: true, contextWindow: 64_000, enabled: true,
    },
    {
      id: 'together', name: 'Together AI', baseUrl: 'https://api.together.xyz/v1',
      model: 'meta-llama/Llama-3.3-70B-Instruct-Turbo', type: 'together', priority: 9, maxRetries: 2,
      keyRequired: true, contextWindow: 128_000, enabled: true,
    },
    {
      id: 'xai', name: 'xAI Grok', baseUrl: 'https://api.x.ai/v1',
      model: 'grok-3-mini', type: 'xai', priority: 10, maxRetries: 2,
      keyRequired: true, contextWindow: 131_072, enabled: true,
    },
    {
      id: 'lmstudio', name: 'LM Studio (Local)', baseUrl: 'http://localhost:1234/v1',
      model: 'local-model', type: 'lmstudio', priority: 11, maxRetries: 1,
      keyRequired: false, contextWindow: 32_000, enabled: true,
    },
    {
      id: 'llamacpp', name: 'llama.cpp server (Local)', baseUrl: 'http://localhost:8080/v1',
      model: 'local-model', type: 'llamacpp', priority: 12, maxRetries: 1,
      keyRequired: false, contextWindow: 32_000, enabled: true,
    },
    {
      id: 'vllm', name: 'vLLM (Local)', baseUrl: 'http://localhost:8000/v1',
      model: 'local-model', type: 'vllm', priority: 13, maxRetries: 1,
      keyRequired: false, contextWindow: 32_000, enabled: true,
    },
  ];

  private keys: Record<string, string> = {};
  private keysPath = '';
  private loaded = false;
  private cooldowns = new Map<string, number>();
  private lastUsed: string | null = null;
  private mainWindow: BrowserWindow | null = null;

  private ensureLoaded() {
    if (this.loaded) return;
    try {
      this.keysPath = path.join(app.getPath('userData'), 'api-keys.enc');
      this.keys = this.loadKeys();
    } catch {}
    this.loaded = true;
  }

  setMainWindow(win: BrowserWindow) {
    this.mainWindow = win;
  }

  private emit(event: string, data: unknown) {
    if (this.mainWindow && !this.mainWindow.isDestroyed()) {
      this.mainWindow.webContents.send(event, data);
    }
  }

  // ------------------------------- Key storage ------------------------------

  private loadKeys(): Record<string, string> {
    try {
      if (!fs.existsSync(this.keysPath)) return {};
      const raw = fs.readFileSync(this.keysPath);
      if (safeStorage.isEncryptionAvailable()) {
        return JSON.parse(safeStorage.decryptString(raw));
      }
      // Fallback: base64 plaintext (safeStorage unavailable, e.g. Linux without keyring)
      return JSON.parse(Buffer.from(raw.toString('utf-8'), 'base64').toString('utf-8'));
    } catch {
      return {};
    }
  }

  private saveKeys() {
    this.ensureLoaded();
    try {
      const json = JSON.stringify(this.keys);
      let data: Buffer;
      if (safeStorage.isEncryptionAvailable()) {
        data = safeStorage.encryptString(json);
      } else {
        data = Buffer.from(Buffer.from(json, 'utf-8').toString('base64'), 'utf-8');
      }
      fs.mkdirSync(path.dirname(this.keysPath), { recursive: true });
      fs.writeFileSync(this.keysPath, data);
    } catch {}
  }

  setKey(providerId: string, key: string) {
    this.ensureLoaded();
    if (key) this.keys[providerId] = key;
    else delete this.keys[providerId];
    this.saveKeys();
  }

  getKey(providerId: string): string | undefined {
    this.ensureLoaded();
    return this.keys[providerId] || undefined;
  }

  // ------------------------------- Health ----------------------------------

  private markDown(providerId: string) {
    this.cooldowns.set(providerId, Date.now() + COOLDOWN_MS);
  }

  isAvailable(providerId: string): boolean {
    const until = this.cooldowns.get(providerId);
    if (!until) return true;
    if (Date.now() >= until) {
      this.cooldowns.delete(providerId);
      return true;
    }
    return false;
  }

  getLastUsed(): string | null {
    return this.lastUsed;
  }

  // ------------------------------- Chain -----------------------------------

  private chain(): ProviderConfig[] {
    return [...this.providers]
      .filter(p => p.enabled)
      .sort((a, b) => a.priority - b.priority);
  }

  private isRetryableError(err: any): boolean {
    if (err?.name === 'AbortError' || err?.name === 'TimeoutError') return false;
    if (err?.status && RETRYABLE_STATUS.has(err.status)) return true;
    const code = err?.cause?.code || err?.code;
    return code === 'ECONNREFUSED' || code === 'ETIMEDOUT' || code === 'ENOTFOUND' ||
           code === 'EAI_AGAIN' || code === 'ECONNRESET' || err?.name === 'TypeError';
  }

  private chatUrl(provider: ProviderConfig): string {
    const base = provider.baseUrl.replace(/\/+$/, '');
    if (provider.type === 'anthropic') return `${base}/messages`;
    return `${base}/chat/completions`;
  }

  private headers(provider: ProviderConfig): Record<string, string> {
    const headers: Record<string, string> = { 'Content-Type': 'application/json' };
    const key = this.getKey(provider.id);
    if (provider.type === 'anthropic') {
      if (key) headers['x-api-key'] = key;
      headers['anthropic-version'] = '2023-06-01';
      return headers;
    }
    if (key) headers['Authorization'] = `Bearer ${key}`;
    if (provider.type === 'openrouter') {
      headers['HTTP-Referer'] = 'https://purple-ide.app';
      headers['X-Title'] = 'Purple IDE';
    }
    return headers;
  }

  private buildBody(provider: ProviderConfig, messages: ChatMessage[], options: ChatOptions, stream: boolean) {
    const tools = options.tools?.length ? options.tools : null;
    if (provider.type === 'anthropic') {
      const system = messages.filter(m => m.role === 'system').map(m => m.content).join('\n\n');
      const rest = messages
        .filter(m => m.role !== 'system')
        .map(m => ({ role: m.role === 'assistant' ? 'assistant' : 'user', content: m.content }));
      return JSON.stringify({
        model: options.model || provider.model,
        max_tokens: options.maxTokens ?? 4096,
        temperature: options.temperature ?? 0.3,
        stream,
        ...(system ? { system } : {}),
        ...(tools ? { tools: toAnthropicTools(tools) } : {}),
        messages: rest.length ? rest : [{ role: 'user', content: 'Hello' }],
      });
    }
    return JSON.stringify({
      model: options.model || provider.model,
      messages,
      temperature: options.temperature ?? 0.3,
      max_tokens: options.maxTokens ?? 4096,
      stream,
      ...(tools ? { tools: toOpenAITools(tools), tool_choice: 'auto' } : {}),
    });
  }

  private fail(provider: ProviderConfig, from: string, reason: string) {
    this.emit('agent:provider-switch', {
      from, to: null, failedProvider: provider.id, reason,
      chain: this.chain().map(p => ({ id: p.id, available: this.isAvailable(p.id) })),
    });
  }

  private succeed(provider: ProviderConfig) {
    if (this.lastUsed !== provider.id) {
      this.emit('agent:provider-switch', { from: this.lastUsed, to: provider.id, reason: 'failover-success' });
      this.lastUsed = provider.id;
    }
  }

  // ------------------------------- Non-streaming ---------------------------

  async chat(messages: ChatMessage[], options: ChatOptions = {}): Promise<ChatResult> {
    const errors: string[] = [];
    for (const provider of this.chain()) {
      if (!this.isAvailable(provider.id)) {
        errors.push(`${provider.id}: cooling down`);
        continue;
      }
      if (provider.keyRequired && !this.getKey(provider.id)) {
        errors.push(`${provider.id}: no API key`);
        continue;
      }
      for (let attempt = 0; attempt <= provider.maxRetries; attempt++) {
        try {
          const result = await this.callOnce(provider, messages, options);
          this.succeed(provider);
          return result;
        } catch (err: any) {
          if (options.signal?.aborted) throw err;
          const status = err?.status;
          errors.push(`${provider.id}#${attempt}: ${err?.message || err}`);
          if (status === 429 || status === 503) {
            // Rate limited / unavailable — stop retrying this provider, move on.
            this.markDown(provider.id);
            this.fail(provider, this.lastUsed || '', `HTTP ${status}`);
            break;
          }
          if (this.isRetryableError(err)) {
            if (attempt === provider.maxRetries) {
              this.markDown(provider.id);
              this.fail(provider, this.lastUsed || '', err?.message || 'connection error');
            }
            continue;
          }
          throw err;
        }
      }
    }
    throw new Error(`All providers failed: ${errors.join('; ')}`);
  }

  private async callOnce(provider: ProviderConfig, messages: ChatMessage[], options: ChatOptions): Promise<ChatResult> {
    const timeout = AbortSignal.timeout(CONNECT_TIMEOUT_MS + 90_000);
    const signal = options.signal
      ? AbortSignal.any([options.signal, timeout])
      : timeout;
    const res = await fetch(this.chatUrl(provider), {
      method: 'POST',
      headers: this.headers(provider),
      body: this.buildBody(provider, messages, options, false),
      signal,
    });
    if (!res.ok) {
      const err: any = new Error(`HTTP ${res.status}`);
      err.status = res.status;
      throw err;
    }
    const data = await res.json();
    if (provider.type === 'anthropic') {
      const content = Array.isArray(data.content)
        ? data.content.map((c: any) => c?.text || '').join('')
        : '';
      return {
        content,
        provider: provider.id,
        model: data.model || provider.model,
        toolCalls: parseAnthropicContent(data.content),
        usage: data.usage ? {
          promptTokens: data.usage.input_tokens,
          completionTokens: data.usage.output_tokens,
        } : undefined,
      };
    }
    return {
      content: data.choices?.[0]?.message?.content ?? '',
      provider: provider.id,
      model: data.model || provider.model,
      toolCalls: parseOpenAIToolCalls(data.choices?.[0]?.message?.tool_calls),
      usage: data.usage ? {
        promptTokens: data.usage.prompt_tokens,
        completionTokens: data.usage.completion_tokens,
      } : undefined,
    };
  }

  // ------------------------------- Streaming -------------------------------

  async chatStream(messages: ChatMessage[], options: ChatOptions = {}, callbacks: StreamCallbacks = {}): Promise<ChatResult> {
    const errors: string[] = [];
    for (const provider of this.chain()) {
      if (!this.isAvailable(provider.id)) {
        errors.push(`${provider.id}: cooling down`);
        continue;
      }
      if (provider.keyRequired && !this.getKey(provider.id)) {
        errors.push(`${provider.id}: no API key`);
        continue;
      }
      try {
        const result = await this.streamOnce(provider, messages, options, callbacks);
        this.succeed(provider);
        return result;
      } catch (err: any) {
        if (options.signal?.aborted) throw err;
        errors.push(`${provider.id}: ${err?.message || err}`);
        this.markDown(provider.id);
        this.fail(provider, this.lastUsed || '', err?.message || 'stream failed');
      }
    }
    throw new Error(`All providers failed (stream): ${errors.join('; ')}`);
  }

  private async streamOnce(
    provider: ProviderConfig,
    messages: ChatMessage[],
    options: ChatOptions,
    callbacks: StreamCallbacks
  ): Promise<ChatResult> {
    const controller = new AbortController();
    const onOuterAbort = () => controller.abort();
    options.signal?.addEventListener('abort', onOuterAbort, { once: true });
    const idleTimer = setTimeout(() => controller.abort(), STREAM_IDLE_TIMEOUT_MS);

    let full = '';
    const nativeCalls = new Map<number, { name: string; json: string }>();
    const anthropicTools = new Map<string, { name: string; json: string }>();
    let anthropicBlockType: string | null = null;
    try {
      const res = await fetch(this.chatUrl(provider), {
        method: 'POST',
        headers: this.headers(provider),
        body: this.buildBody(provider, messages, options, true),
        signal: controller.signal,
      });
      if (!res.ok) {
        const err: any = new Error(`HTTP ${res.status}`);
        err.status = res.status;
        throw err;
      }
      if (!res.body) throw new Error('Empty response body');

      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let buffer = '';

      for (;;) {
        if (callbacks.shouldAbort?.()) { controller.abort(); break; }
        const { done, value } = await reader.read();
        if (done) break;
        idleTimer.refresh();
        buffer += decoder.decode(value, { stream: true });
        const lines = buffer.split('\n');
        buffer = lines.pop() || '';
        for (const line of lines) {
          const trimmed = line.trim();
          if (!trimmed.startsWith('data:')) continue;
          const payload = trimmed.slice(5).trim();
          if (payload === '[DONE]') continue;
          try {
            const json = JSON.parse(payload);
            if (provider.type === 'anthropic') {
              if (json.type === 'content_block_start' && json.content_block?.type === 'tool_use') {
                anthropicBlockType = 'tool_use';
                anthropicTools.set(json.content_block.id, { name: json.content_block.name, json: '' });
                continue;
              }
              if (json.type === 'content_block_delta' && json.delta?.text) {
                full += json.delta.text;
                callbacks.onDelta?.(json.delta.text, full);
                continue;
              }
              if (json.type === 'content_block_delta' && anthropicBlockType === 'tool_use' && json.delta?.partial_json) {
                const current = [...anthropicTools.values()].pop();
                if (current) current.json += json.delta.partial_json;
                continue;
              }
              if (json.type === 'content_block_stop') anthropicBlockType = null;
              continue;
            }
            const delta: string = json.choices?.[0]?.delta?.content ?? '';
            if (delta) {
              full += delta;
              callbacks.onDelta?.(delta, full);
            }
            const tcDelta = json.choices?.[0]?.delta?.tool_calls;
            if (Array.isArray(tcDelta)) {
              for (const tc of tcDelta) {
                const idx = typeof tc.index === 'number' ? tc.index : 0;
                const entry = nativeCalls.get(idx) ?? { name: '', json: '' };
                if (tc.function?.name) entry.name += tc.function.name;
                if (tc.function?.arguments) entry.json += tc.function.arguments;
                nativeCalls.set(idx, entry);
              }
            }
          } catch {}
        }
      }
      const toolCalls = [
        ...[...nativeCalls.entries()].sort((a, b) => a[0] - b[0]).map(([, v]) => v),
        ...[...anthropicTools.values()],
      ]
        .filter(v => v.name)
        .map(v => ({ name: v.name, arguments: safeParseArgs(v.json) }));
      return { content: full, provider: provider.id, model: provider.model, toolCalls: toolCalls.length ? toolCalls : undefined };
    } finally {
      clearTimeout(idleTimer);
      options.signal?.removeEventListener('abort', onOuterAbort);
    }
  }

  // ------------------------------- Info ------------------------------------

  getProviders(): ProviderConfig[] {
    return this.providers;
  }

  estimateTokens(text: string): number {
    return Math.ceil(text.length / 4);
  }
}

export const modelRouter = new ModelRouter();
