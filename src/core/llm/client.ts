import OpenAI from 'openai';
import {
  ChatMessage,
  ToolDefinition,
  LLMOptions,
  StreamEvent,
  LLMResponse,
  ToolCall,
  TokenUsage,
} from './types.js';
import { ModelMetadata } from '../../config/types.js';
import { DEFAULT_PRESET_CONFIG } from '../../config/defaults.js';

export function extractTokenUsage(rawUsage: any): TokenUsage {
  if (!rawUsage) {
    return {
      promptTokens: 0,
      completionTokens: 0,
      totalTokens: 0,
      cachedTokens: 0,
      cacheHitRate: 0,
    };
  }

  const promptTokens = Number(rawUsage.prompt_tokens ?? rawUsage.input_tokens ?? 0);
  const completionTokens = Number(rawUsage.completion_tokens ?? rawUsage.output_tokens ?? 0);
  const totalTokens = Number(rawUsage.total_tokens ?? (promptTokens + completionTokens));

  const cachedTokens = Number(
    rawUsage.prompt_tokens_details?.cached_tokens ??
    rawUsage.prompt_cache_hit_tokens ??
    rawUsage.cache_read_input_tokens ??
    rawUsage.cachedContentTokenCount ??
    0
  );

  const reasoningTokens =
    rawUsage.completion_tokens_details?.reasoning_tokens !== undefined
      ? Number(rawUsage.completion_tokens_details.reasoning_tokens)
      : rawUsage.reasoning_tokens !== undefined
      ? Number(rawUsage.reasoning_tokens)
      : undefined;

  const cacheHitRate = promptTokens > 0 ? (cachedTokens / promptTokens) * 100 : 0;

  return {
    promptTokens,
    completionTokens,
    totalTokens,
    cachedTokens,
    cacheHitRate: Math.round(cacheHitRate * 10) / 10,
    reasoningTokens,
  };
}

export interface LLMClientConfig {
  apiKey: string;
  baseUrl: string;
  defaultModel: string;
  provider: string;
  maxRetries?: number;
  retryBaseDelayMs?: number;
}

export function isUtilityOrNonChatModel(id: string): boolean {
  const clean = id.replace(/^models\//i, '').toLowerCase();
  return (
    clean.includes('embed') ||
    clean.includes('whisper') ||
    clean.includes('tts') ||
    clean.includes('dall-e') ||
    clean.includes('imagen') ||
    clean.includes('flux') ||
    clean.includes('video') ||
    clean.includes('moderation') ||
    clean.includes('guard') ||
    clean.includes('shield') ||
    clean.includes('safety') ||
    clean.includes('aqa') ||
    clean.includes('deep-research') ||
    clean.includes('research-preview') ||
    clean.includes('learnlm') ||
    clean.includes('babbage') ||
    clean.includes('curie') ||
    clean.includes('ada') ||
    clean.includes('davinci') ||
    clean.includes('realtime') ||
    clean.includes('audio') ||
    clean.includes('rerank') ||
    clean.includes('similarity') ||
    clean.includes('search') ||
    clean.includes('transcription')
  );
}

export function filterLatestModels(models: ModelMetadata[]): ModelMetadata[] {
  // 1. Filter out utility non-chat models
  const chatCandidates = models.filter((m) => !isUtilityOrNonChatModel(m.id));

  if (chatCandidates.length <= 1) {
    return chatCandidates;
  }

  // 2. Parse root vendor family, sub-variant, and numerical version dynamically
  const parseModelInfo = (id: string) => {
    const cleanId = id.replace(/^models\//i, '').toLowerCase();
    const isDatedSnapshot = /\b\d{4}[-_]?\d{2}[-_]?\d{2}\b|\b\d{2}[-_]\d{4}\b|\b\d{4}\b|\b\d{2}[-_]\d{2}\b/.test(cleanId);

    // Strip date sequences first so dates like 12-2025 or 20250219 are NEVER parsed as versions
    const undatedId = cleanId
      .replace(/\b\d{4}[-_]?\d{2}[-_]?\d{2}\b/g, '')
      .replace(/\b\d{2}[-_]\d{4}\b/g, '')
      .replace(/\b20\d{2}\b/g, '')
      .replace(/\b\d{4}\b/g, '')
      .replace(/\b\d{2}[-_]\d{2}\b/g, '')
      .replace(/[-_]+/g, '-')
      .replace(/^-|-$/g, '');

    // Root family is the first alpha segment (e.g. "gemini", "claude", "gpt", "deepseek", "qwen", "glm")
    const rootMatch = cleanId.match(/^([a-z]+)/);
    const rootFamily = rootMatch ? rootMatch[1] : cleanId;

    let version = 1.0;
    const compoundMatch = undatedId.match(/(?:^|[-_v])(\d+)[-.](\d+)/);
    if (compoundMatch && compoundMatch[1] && compoundMatch[2]) {
      version = parseFloat(`${compoundMatch[1]}.${compoundMatch[2]}`);
    } else {
      const vMatch = undatedId.match(/(?:^|[-_v])(\d+(?:\.\d+)?)/);
      if (vMatch && vMatch[1]) {
        version = parseFloat(vMatch[1]);
      }
    }

    const subFamilyKey = undatedId
      .replace(/[-_v]?\d+(?:\.\d+)?[-_]?/g, '-')
      .replace(/[-_]+/g, '-')
      .replace(/^-|-$/g, '');

    return { rootFamily, subFamilyKey: subFamilyKey || undatedId, version, isDatedSnapshot, cleanId };
  };

  const parsedList = chatCandidates.map((m) => ({ item: m, info: parseModelInfo(m.id) }));

  // Find max major version for each root family
  const rootMaxVersions = new Map<string, number>();
  for (const p of parsedList) {
    const currentMax = rootMaxVersions.get(p.info.rootFamily) || 0;
    if (p.info.version > currentMax) {
      rootMaxVersions.set(p.info.rootFamily, p.info.version);
    }
  }

  // Filter out obsolete generations across the root family
  const generationFiltered = parsedList.filter((p) => {
    const maxV = rootMaxVersions.get(p.info.rootFamily) || 1;
    if (maxV >= 3) {
      return p.info.version >= Math.floor(maxV);
    }
    if (maxV >= 2) {
      // For version 2.x (e.g. Gemini 2.x, Qwen 2.x), retain versions >= 1.5
      return p.info.version >= 1.5;
    }
    return true;
  });

  // Group by subFamilyKey to deduplicate dated snapshots vs canonical alias
  const subFamilyGroups = new Map<string, Array<(typeof parsedList)[0]>>();
  for (const p of generationFiltered) {
    const group = subFamilyGroups.get(p.info.subFamilyKey) || [];
    group.push(p);
    subFamilyGroups.set(p.info.subFamilyKey, group);
  }

  const result: ModelMetadata[] = [];
  for (const [, group] of subFamilyGroups.entries()) {
    const hasCanonicalAlias = group.some((g) => !g.info.isDatedSnapshot);
    for (const g of group) {
      if (hasCanonicalAlias && g.info.isDatedSnapshot && group.length > 1) {
        continue;
      }
      result.push(g.item);
    }
  }

  return result.length > 0 ? result : chatCandidates;
}



export function parseModelMetadataFromId(
  id: string,
  provider: string,
  explicitContext?: number
): ModelMetadata {
  const lower = id.toLowerCase();
  let contextWindow = 200000; // Default to 200K when not explicitly declared
  let hasExplicitContext = false;

  // 1. Explicit context reported directly by API response object
  if (typeof explicitContext === 'number' && explicitContext > 0) {
    contextWindow = explicitContext;
    hasExplicitContext = true;
  } else {
    // 2. Generic numerical & context pattern extraction from model ID
    const mMatch = lower.match(/(?:^|[-_.:])(\d+)m(?:[-_.:]|$)/i) || lower.match(/(\d+)m\b/i);
    const kMatch = lower.match(/(?:^|[-_.:])(\d+)k(?:[-_.:]|$)/i) || lower.match(/(\d+)k\b/i);
    const numMatch = lower.match(/(?:^|[-_.:])(\d{6,})(?:[-_.:]|$)/);

    if (mMatch && mMatch[1]) {
      contextWindow = parseInt(mMatch[1], 10) * 1000000;
      hasExplicitContext = true;
    } else if (kMatch && kMatch[1]) {
      contextWindow = parseInt(kMatch[1], 10) * 1000;
      hasExplicitContext = true;
    } else if (numMatch && numMatch[1]) {
      contextWindow = parseInt(numMatch[1], 10);
      hasExplicitContext = true;
    } else if (
      lower.includes('grok-4.7') ||
      lower.includes('grok-4.6') ||
      lower.includes('grok-4.5')
    ) {
      contextWindow = 500000;
      hasExplicitContext = true;
    } else if (lower === 'hy3' || lower.startsWith('hy3-')) {
      contextWindow = 256000;
      hasExplicitContext = true;
    } else if (
      lower.includes('long') ||
      lower.includes('gemini') ||
      lower.includes('kimi') ||
      lower.includes('moonshot') ||
      lower.includes('minimax-m4') ||
      lower.includes('minimax-m3') ||
      lower === 'hy4' ||
      lower.startsWith('hy4-') ||
      lower.includes('deepseek-flash') ||
      lower.includes('deepseek-v4') ||
      lower.includes('deepseek-r2') ||
      (lower.includes('deepseek') && (lower.includes('v4') || lower.includes('1m'))) ||
      lower.includes('gpt-6') ||
      lower.includes('gpt-5') ||
      lower.includes('astra') ||
      lower.includes('sol') ||
      lower.includes('terra') ||
      lower.includes('luna') ||
      lower.includes('glm-5') ||
      lower.includes('grok-4') ||
      lower.includes('qwen') ||
      lower.includes('qwen3') ||
      lower.includes('qwen4')
    ) {
      contextWindow = 1000000;
      hasExplicitContext = true;
    } else if (
      lower.includes('claude')
    ) {
      // Claude 4.x / 5.x series: 1M context window
      contextWindow = 1000000;
      hasExplicitContext = true;
    }
  }

  const is1M = contextWindow >= 1000000;
  const contextDisplay = is1M
    ? '1M'
    : contextWindow >= 1000
    ? `${Math.round(contextWindow / 1000)}k`
    : `${contextWindow}`;

  const isReasoning =
    lower.includes('reasoner') ||
    lower.includes('reasoning') ||
    lower.includes('thinking') ||
    lower.includes('r1') ||
    lower.includes('r2') ||
    lower.includes('o1') ||
    lower.includes('o3') ||
    lower.includes('o4') ||
    lower.includes('flash') ||
    lower.includes('zero') ||
    lower.includes('astra') ||
    lower.includes('sol') ||
    lower.includes('terra') ||
    lower.includes('luna') ||
    lower.includes('gpt-6') ||
    lower.includes('gpt-5.5') ||
    lower.includes('gpt-5.6') ||
    lower.includes('gemini-4') ||
    lower.includes('claude-sonnet-5') ||
    lower.includes('claude-opus-5') ||
    lower.includes('claude-fable-5') ||
    lower.includes('claude-haiku-5') ||
    lower.includes('qwen4') ||
    lower.includes('glm-5.4') ||
    lower.includes('grok-4.7') ||
    lower.includes('grok-4.6') ||
    lower.includes('grok-4.5') ||
    lower.includes('kimi-k3') ||
    lower.includes('minimax-m4') ||
    lower.includes('minimax-m3') ||
    lower === 'hy4' ||
    lower.startsWith('hy4-') ||
    lower === 'hy3' ||
    lower.startsWith('hy3-');

  const lacksToolSupport =
    lower === 'o1-mini' ||
    lower === 'o1-preview' ||
    lower.startsWith('o1-mini-') ||
    lower.startsWith('o1-preview-');

  return {
    id,
    name: id,
    provider,
    context: contextDisplay,
    contextWindow,
    is1MContext: is1M,
    hasExplicitContext,
    supportsTools: !lacksToolSupport,
    supportsReasoning: isReasoning,
  };
}

export function extractModelsFromErrorMessage(errorMsg: string, provider: string): ModelMetadata[] {
  const regex = /(?:supported\s+(?:API\s+)?model\s+names\s+are|supported\s+models\s+(?:are|include)|available\s+models\s+(?:are|include)|valid\s+models\s+(?:are|include))\s*:?\s*([\s\S]+?)(?:\s*,\s*but\s+you|\.\s+[A-Z]|\.$|$)/i;
  const match = errorMsg.match(regex);
  if (!match || !match[1]) return [];

  const rawList = match[1];
  const tokens = rawList.split(/[\s,，、]+/).map((t) => t.trim()).filter(Boolean);
  const stopWords = new Set(['or', 'and', 'are', 'is', 'the', 'but', 'you', 'passed', 'a', 'an']);

  const candidates: ModelMetadata[] = [];
  for (const tok of tokens) {
    let cleaned = tok.replace(/^["'`]+|[.,;:"'`]+$/g, '').trim();
    if (cleaned.startsWith('(') && cleaned.endsWith(')')) {
      cleaned = cleaned.slice(1, -1).trim();
    }
    if (cleaned.startsWith('[') && cleaned.endsWith(']')) {
      cleaned = cleaned.slice(1, -1).trim();
    }
    if (!cleaned || stopWords.has(cleaned.toLowerCase())) continue;
    if (isUtilityOrNonChatModel(cleaned)) continue;

    if (cleaned.length >= 2 && !candidates.some((m) => m.id === cleaned)) {
      const meta = parseModelMetadataFromId(cleaned, provider);
      candidates.push(meta);
    }
  }

  return filterLatestModels(candidates);
}


export function isRetryableStreamError(err: any): boolean {
  if (!err) return false;
  if (err.name === 'AbortError') return false;

  const status = Number(err.status ?? err.statusCode ?? err.response?.status);
  if (status === 401 || status === 403 || status === 404 || status === 400 || status === 422) {
    return false;
  }
  if (status === 408 || status === 429 || (status >= 500 && status <= 599)) {
    return true;
  }

  const msg = String(err.message || err).toLowerCase();
  return (
    msg.includes('429') ||
    msg.includes('rate limit') ||
    msg.includes('too many requests') ||
    msg.includes('overloaded') ||
    msg.includes('502') ||
    msg.includes('503') ||
    msg.includes('504') ||
    msg.includes('529') ||
    msg.includes('econnreset') ||
    msg.includes('etimedout') ||
    msg.includes('epipe') ||
    msg.includes('socket hang up') ||
    msg.includes('fetch failed') ||
    msg.includes('network error')
  );
}

export function stripUnsupportedPayloadParams(payload: Record<string, any>, err: any): boolean {
  const status = Number(err?.status ?? err?.statusCode ?? err?.response?.status);
  const msg = String(err?.message || err || '').toLowerCase();

  // Only attempt parameter degradation on client-side validation / bad-request errors
  const isParamError =
    status === 400 ||
    status === 422 ||
    msg.includes('400') ||
    msg.includes('422') ||
    msg.includes('unsupported') ||
    msg.includes('unrecognized') ||
    msg.includes('unknown field') ||
    msg.includes('extra_forbidden') ||
    msg.includes('invalid parameter');

  if (!isParamError) {
    return false;
  }

  let stripped = false;

  if (
    payload.stream_options !== undefined &&
    (msg.includes('stream_options') || msg.includes('include_usage'))
  ) {
    delete payload.stream_options;
    stripped = true;
  }

  if (payload.reasoning_effort !== undefined && msg.includes('reasoning_effort')) {
    delete payload.reasoning_effort;
    stripped = true;
  }

  if (
    payload.thinking_config !== undefined &&
    (msg.includes('thinking_config') || msg.includes('thinking_budget'))
  ) {
    delete payload.thinking_config;
    stripped = true;
  }

  if (payload.temperature !== undefined && msg.includes('temperature')) {
    delete payload.temperature;
    stripped = true;
  }

  // Generic unknown/extra parameter error: strip all non-standard optional extensions at once
  if (
    !stripped &&
    (msg.includes('unknown field') ||
      msg.includes('unrecognized request argument') ||
      msg.includes('extra_forbidden') ||
      msg.includes('additional properties are not allowed'))
  ) {
    if (payload.thinking_config !== undefined) {
      delete payload.thinking_config;
      stripped = true;
    }
    if (payload.reasoning_effort !== undefined) {
      delete payload.reasoning_effort;
      stripped = true;
    }
    if (payload.stream_options !== undefined) {
      delete payload.stream_options;
      stripped = true;
    }
  }

  return stripped;
}

function sleepWithAbort(ms: number, signal?: AbortSignal): Promise<void> {
  if (ms <= 0) return Promise.resolve();
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new Error('Task was cancelled'));
      return;
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(new Error('Task was cancelled'));
    };
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

export class LLMClient {
  private client: OpenAI;
  public config: LLMClientConfig;

  constructor(config: LLMClientConfig) {
    this.config = config;
    this.client = new OpenAI({
      apiKey: config.apiKey || 'not-needed',
      baseURL: config.baseUrl,
      dangerouslyAllowBrowser: false,
      maxRetries: 0,
    });
  }

  /**
   * Send a streaming chat completion request
   */
  async *chatStream(
    messages: ChatMessage[],
    options: LLMOptions = {}
  ): AsyncGenerator<StreamEvent, LLMResponse, unknown> {
    const model = options.model || this.config.defaultModel;
    const tools = options.tools && options.tools.length > 0 ? options.tools : undefined;

    // Convert messages for OpenAI SDK
    const formattedMessages: OpenAI.Chat.Completions.ChatCompletionMessageParam[] = messages.map(
      (msg) => {
        if (msg.role === 'tool') {
          return {
            role: 'tool',
            content: msg.content || '',
            tool_call_id: msg.tool_call_id || '',
          };
        }
        if (msg.role === 'assistant') {
          const hasTools = msg.tool_calls && msg.tool_calls.length > 0;
          return {
            role: 'assistant',
            content: msg.content ?? (hasTools ? null : '[Interrupted]'),
            tool_calls: hasTools ? (msg.tool_calls as any) : undefined,
          };
        }
        return {
          role: msg.role as 'system' | 'user',
          content: msg.content || '',
        };
      }
    );

    const requestPayload: any = {
      model,
      messages: formattedMessages,
      tools: tools as any,
      tool_choice: tools ? options.toolChoice || 'auto' : undefined,
      temperature: options.temperature ?? 0.7,
      max_tokens: options.maxTokens,
      stream: true,
      stream_options: { include_usage: true },
    };

    if (options.thinkingEffort) {
      if (options.thinkingEffort === 'off') {
        if (this.config.provider === 'gemini') {
          requestPayload.thinking_config = { thinking_budget: 0 };
        }
      } else {
        requestPayload.reasoning_effort = options.thinkingEffort;
        if (this.config.provider === 'gemini') {
          const budgetMap: Record<string, number> = {
            low: 1024,
            medium: 8192,
            high: 32768,
          };
          requestPayload.thinking_config = {
            thinking_budget: budgetMap[options.thinkingEffort] || 8192,
          };
        }
      }
    }

    const maxRetries = this.config.maxRetries ?? 3;
    const retryBaseDelayMs = this.config.retryBaseDelayMs ?? 500;
    let stream: AsyncIterable<any> | undefined;
    let transientAttempt = 0;
    let paramFallbackAttempts = 0;

    while (true) {
      if (options.signal?.aborted) {
        throw new Error('Task was cancelled');
      }

      try {
        stream = await this.client.chat.completions.create(
          requestPayload as OpenAI.Chat.Completions.ChatCompletionCreateParamsStreaming,
          options.signal ? { signal: options.signal } : undefined
        );
        break;
      } catch (err: any) {
        if (options.signal?.aborted || err?.name === 'AbortError') {
          throw err;
        }

        // 1. Automatic parameter degradation for OpenAI-compatible endpoints
        if (paramFallbackAttempts < 3 && stripUnsupportedPayloadParams(requestPayload, err)) {
          paramFallbackAttempts++;
          continue;
        }

        // 2. Exponential backoff retry for transient 429 / 5xx / network errors
        if (transientAttempt < maxRetries && isRetryableStreamError(err)) {
          const delayMs = Math.round(retryBaseDelayMs * Math.pow(2, transientAttempt));
          transientAttempt++;
          await sleepWithAbort(delayMs, options.signal);
          continue;
        }

        throw err;
      }
    }

    let fullContent = '';
    let fullReasoning = '';
    let lastRawUsage: any = undefined;
    const toolCallsMap = new Map<number, { id: string; name: string; arguments: string }>();

    for await (const chunk of stream) {
      if ((chunk as any)?.usage) {
        lastRawUsage = (chunk as any).usage;
      }

      const choice = chunk.choices?.[0];
      if (!choice) continue;

      const delta = choice.delta as any;

      // 1. Handle reasoning / thought stream (DeepSeek R1 / o1 / o3-mini)
      if (delta?.reasoning_content) {
        fullReasoning += delta.reasoning_content;
        yield { type: 'reasoning', delta: delta.reasoning_content };
      }

      // 2. Handle standard content text stream
      if (delta?.content) {
        fullContent += delta.content;
        yield { type: 'text', delta: delta.content };
      }

      // 3. Handle Tool Calls
      if (delta?.tool_calls && Array.isArray(delta.tool_calls)) {
        for (const tc of delta.tool_calls) {
          const index = tc.index;
          let entry = toolCallsMap.get(index);

          if (!entry) {
            entry = {
              id: tc.id || `call_${Date.now()}_${index}`,
              name: tc.function?.name || '',
              arguments: '',
            };
            toolCallsMap.set(index, entry);
            yield {
              type: 'tool_call_start',
              index,
              id: entry.id,
              name: entry.name,
            };
          }

          if (tc.function?.name && !entry.name) {
            entry.name = tc.function.name;
          }

          if (tc.function?.arguments) {
            entry.arguments += tc.function.arguments;
            yield {
              type: 'tool_call_delta',
              index,
              argumentsDelta: tc.function.arguments,
            };
          }
        }
      }
    }

    const sortedEntries = Array.from(toolCallsMap.entries()).sort(([a], [b]) => a - b);
    const toolCalls: ToolCall[] = sortedEntries.map(([, entry]) => ({
      id: entry.id,
      type: 'function',
      function: {
        name: entry.name,
        arguments: entry.arguments || '{}',
      },
    }));

    for (let i = 0; i < sortedEntries.length; i++) {
      yield {
        type: 'tool_call_done',
        index: sortedEntries[i][0],
        toolCall: toolCalls[i],
      };
    }

    const finalUsage = lastRawUsage ? extractTokenUsage(lastRawUsage) : undefined;

    yield {
      type: 'done',
      fullContent,
      fullReasoning: fullReasoning || undefined,
      toolCalls: toolCalls.length > 0 ? toolCalls : undefined,
      usage: finalUsage,
    };

    return {
      content: fullContent,
      reasoningContent: fullReasoning || undefined,
      toolCalls: toolCalls.length > 0 ? toolCalls : undefined,
      usage: finalUsage,
    };
  }

  /**
   * Execute chat completion to end
   */
  async chat(messages: ChatMessage[], options: LLMOptions = {}): Promise<LLMResponse> {
    let fullContent = '';
    let fullReasoning = '';
    let usage: TokenUsage | undefined;
    const toolCalls: ToolCall[] = [];

    for await (const event of this.chatStream(messages, options)) {
      if (event.type === 'text') {
        fullContent += event.delta;
      } else if (event.type === 'reasoning') {
        fullReasoning += event.delta;
      } else if (event.type === 'tool_call_done') {
        toolCalls.push(event.toolCall);
      } else if (event.type === 'done') {
        usage = event.usage;
        if (toolCalls.length === 0 && event.toolCalls && event.toolCalls.length > 0) {
          toolCalls.push(...event.toolCalls);
        }
      }
    }

    return {
      content: fullContent,
      reasoningContent: fullReasoning || undefined,
      toolCalls: toolCalls.length > 0 ? toolCalls : undefined,
      usage,
    };
  }

  /**
   * Fast connection probe (1-token test)
   */
  async probeConnection(model?: string): Promise<{ ok: boolean; latencyMs: number; error?: string }> {
    const start = Date.now();
    const probeModel =
      model ||
      (this.config.defaultModel && this.config.defaultModel !== 'dummy' ? this.config.defaultModel : undefined) ||
      (this.config.provider === 'deepseek'
        ? 'deepseek-flash'
        : this.config.provider === 'gemini'
        ? 'gemini-4-neon'
        : this.config.provider === 'anthropic'
        ? 'claude-sonnet-5-5'
        : this.config.provider === 'grok'
        ? 'grok-4.7'
        : this.config.provider === 'glm'
        ? 'GLM-5.4'
        : this.config.provider === 'qwen'
        ? 'qwen4-max'
        : this.config.provider === 'moonshot'
        ? 'kimi-k3.1-pro'
        : this.config.provider === 'minimax'
        ? 'MiniMax-M4'
        : this.config.provider === 'hunyuan'
        ? 'hy4'
        : 'gpt-6.3-astra');

    try {
      await this.client.chat.completions.create({
        model: probeModel,
        messages: [{ role: 'user', content: 'hi' }],
        max_tokens: 1,
      });
      return {
        ok: true,
        latencyMs: Date.now() - start,
      };
    } catch (err: any) {
      const errMsg = err?.message || String(err);
      if (/supported\s+(?:API\s+)?models?\s+names?\s+are/i.test(errMsg)) {
        return {
          ok: true,
          latencyMs: Date.now() - start,
        };
      }
      return {
        ok: false,
        latencyMs: Date.now() - start,
        error: errMsg,
      };
    }
  }


  /**
   * Fetch dynamic remote models list from /v1/models (filtering to latest chat/reasoning models)
   */
  async listRemoteModels(): Promise<ModelMetadata[]> {
    try {
      const response = await this.client.models.list();
      const candidates: ModelMetadata[] = [];

      for (const item of response.data) {
        const id = item.id;
        if (isUtilityOrNonChatModel(id)) {
          continue;
        }

        const rawItem = item as any;
        const reportedContext =
          rawItem.context_length ||
          rawItem.context_window ||
          rawItem.max_tokens ||
          rawItem.max_input_tokens ||
          rawItem.top_provider?.context_length;

        const meta = parseModelMetadataFromId(id, this.config.provider, reportedContext);
        candidates.push(meta);
      }

      return filterLatestModels(candidates);
    } catch {
      return [];
    }
  }


  /**
   * Comprehensive model discovery and connection verification
   */
  async discoverSupportedModels(): Promise<{
    probeOk: boolean;
    latencyMs: number;
    models: ModelMetadata[];
    error?: string;
  }> {
    const start = Date.now();

    // 1. First try listing models from /v1/models endpoint
    try {
      const remote = await this.listRemoteModels();
      if (remote.length > 0) {
        return {
          probeOk: true,
          latencyMs: Date.now() - start,
          models: remote,
        };
      }
    } catch {
      // Fall through to probe
    }

    // 2. Chat completion probe to verify credentials and capture error hints
    try {
      await this.client.chat.completions.create({
        model: this.config.defaultModel || 'dummy',
        messages: [{ role: 'user', content: 'hi' }],
        max_tokens: 1,
      });

      const defaultMeta = this.config.defaultModel && this.config.defaultModel !== 'dummy'
        ? parseModelMetadataFromId(this.config.defaultModel, this.config.provider)
        : null;

      return {
        probeOk: true,
        latencyMs: Date.now() - start,
        models: defaultMeta ? [defaultMeta] : [],
      };
    } catch (err: any) {
      const errorMsg = err?.message || String(err);
      const extracted = extractModelsFromErrorMessage(errorMsg, this.config.provider);

      if (extracted.length > 0) {
        return {
          probeOk: true,
          latencyMs: Date.now() - start,
          models: extracted,
        };
      }

      const isAuthOrNetworkError =
        errorMsg.includes('401') ||
        errorMsg.includes('403') ||
        errorMsg.includes('400') ||
        errorMsg.includes('API_KEY_INVALID') ||
        errorMsg.includes('API key not valid') ||
        errorMsg.includes('invalid_api_key') ||
        errorMsg.includes('Incorrect API key') ||
        errorMsg.includes('Unauthorized') ||
        errorMsg.includes('Forbidden') ||
        errorMsg.includes('ECONNREFUSED') ||
        errorMsg.includes('ENOTFOUND') ||
        errorMsg.includes('ETIMEDOUT') ||
        errorMsg.includes('fetch failed');

      return {
        probeOk: !isAuthOrNetworkError,
        latencyMs: Date.now() - start,
        models: [],
        error: isAuthOrNetworkError ? errorMsg : undefined,
      };
    }
  }

  /**
   * Fast verification probe for a specific provider and API key
   */
  static async verifyApiKey(
    provider: string,
    apiKey: string,
    baseUrl?: string,
    modelId?: string
  ): Promise<{ success: boolean; latencyMs: number; error?: string }> {
    if (!apiKey || apiKey.trim().length === 0) {
      return {
        success: false,
        latencyMs: 0,
        error: 'API Key is empty.',
      };
    }

    const start = Date.now();
    const cleanKey = apiKey.trim();
    const effectiveBaseUrl = baseUrl || 'https://api.openai.com/v1';
    const effectiveModel = modelId && modelId !== 'dummy' ? modelId : (DEFAULT_PRESET_CONFIG.providers[provider]?.defaultModel || 'default');

    const probeClient = new LLMClient({
      apiKey: cleanKey,
      baseUrl: effectiveBaseUrl,
      defaultModel: effectiveModel,
      provider,
    });

    // 1. Try listing remote models via /v1/models endpoint
    try {
      const models = await probeClient.listRemoteModels();
      if (models && models.length > 0) {
        return { success: true, latencyMs: Date.now() - start };
      }
    } catch {
      // If endpoint doesn't support models.list, continue to chat probe
    }

    // 2. Chat completion probe with 1 token
    try {
      await probeClient.client.chat.completions.create(
        {
          model: effectiveModel,
          messages: [{ role: 'user', content: 'hi' }],
          max_tokens: 1,
        },
        { timeout: 8000 }
      );
      return { success: true, latencyMs: Date.now() - start };
    } catch (err: any) {
      const errMsg = err?.message || String(err);

      // Explicit authentication / authorization failure patterns:
      const isAuthError =
        errMsg.includes('401') ||
        errMsg.includes('API_KEY_INVALID') ||
        errMsg.includes('API key not valid') ||
        errMsg.includes('invalid_api_key') ||
        errMsg.includes('Incorrect API key') ||
        errMsg.includes('Unauthorized') ||
        errMsg.includes('Authentication Fails') ||
        errMsg.includes('403') ||
        errMsg.includes('Forbidden') ||
        errMsg.includes('Insufficient Balance') ||
        errMsg.includes('insufficient_quota') ||
        errMsg.includes('credit limit');

      if (isAuthError) {
        return {
          success: false,
          latencyMs: Date.now() - start,
          error: errMsg,
        };
      }

      // Other errors (e.g. model not found, parameters error) mean the API Key itself passed authentication
      return { success: true, latencyMs: Date.now() - start };
    }
  }
}
