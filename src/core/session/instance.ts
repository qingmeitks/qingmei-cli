import { SessionManager } from '../session.js';
import { ChatMessage, ToolCall, TokenUsage } from '../llm/types.js';
import { LLMClient } from '../llm/client.js';
import { ToolDispatcher } from '../dispatcher.js';
import { ContextManager } from '../context.js';
import { ModelMetadata, SecurityMode, ThinkingEffort } from '../../config/types.js';
import { ToolExecutionContext, ConfirmActionDetails } from '../../tools/types.js';
import { SessionStatus, SessionSummary, SessionInstanceCallbacks } from './types.js';
import { SessionSnapshotState } from './storage.js';
import { SessionTracker } from '../stats/tracker.js';
import { FileChangeTracker } from '../undo.js';

export interface SessionInstanceConfig {
  id?: string;
  name?: string;
  displayIndex: number;
  workingDirectory: string;
  securityMode: SecurityMode;
  isWorkspaceTrusted?: boolean;
  thinkingEffort?: ThinkingEffort;
  llmClient: LLMClient;
  activeModel: ModelMetadata;
  dispatcher: ToolDispatcher;
  contextManager: ContextManager;
  tracker?: SessionTracker;
  initialMessages?: ChatMessage[];
  createdAt?: number;
  updatedAt?: number;
}

export class SessionInstance {
  public id: string;
  public name?: string;
  public displayIndex: number;
  public status: SessionStatus = 'ready';
  public currentAction?: string;
  public sessionManager: SessionManager;
  public tracker: SessionTracker;
  public fileChanges: FileChangeTracker = new FileChangeTracker();
  public historyLines: string[] = [];
  public draftInput: string = '';
  public workingDirectory: string;
  public securityMode: SecurityMode;
  public isWorkspaceTrusted: boolean = true;
  public thinkingEffort: ThinkingEffort = 'medium';
  public llmClient: LLMClient;
  public activeModel: ModelMetadata;
  public dispatcher: ToolDispatcher;
  public contextManager: ContextManager;
  public createdAt: number;
  public updatedAt: number;
  public maxSteps = 25;

  private runningPromise?: Promise<string>;
  private abortController?: AbortController;

  constructor(config: SessionInstanceConfig) {
    this.displayIndex = config.displayIndex;
    this.name = config.name;
    this.workingDirectory = config.workingDirectory;
    this.securityMode = config.securityMode;
    this.isWorkspaceTrusted = config.isWorkspaceTrusted !== false;
    this.thinkingEffort = config.thinkingEffort || 'medium';
    this.llmClient = config.llmClient;
    this.activeModel = config.activeModel;
    this.dispatcher = config.dispatcher;
    this.contextManager = config.contextManager;
    this.tracker = config.tracker || new SessionTracker();

    this.sessionManager = new SessionManager();
    if (config.id) {
      this.sessionManager.sessionId = config.id;
    }
    this.id = this.sessionManager.sessionId;
    if (config.name) {
      this.sessionManager.sessionName = config.name;
    }
    if (config.initialMessages && config.initialMessages.length > 0) {
      this.sessionManager.messages = [...config.initialMessages];
    }
    this.createdAt = config.createdAt || Date.now();
    this.updatedAt = config.updatedAt || Date.now();
  }

  get isRunning(): boolean {
    return this.status === 'running' || this.status === 'waiting_confirm';
  }

  setStatus(status: SessionStatus, actionDetail?: string): void {
    this.status = status;
    this.currentAction = actionDetail;
    this.updatedAt = Date.now();
  }

  getSummary(usedTokens = 0): SessionSummary {
    return {
      id: this.id,
      name: this.name,
      status: this.status,
      currentAction: this.currentAction,
      messageCount: this.sessionManager.messages.length,
      usedTokens,
      preview: this.sessionManager.toSnapshot(this.workingDirectory, usedTokens).preview,
      createdAt: this.createdAt,
      updatedAt: this.updatedAt,
    };
  }

  abort(): void {
    if (this.abortController) {
      this.abortController.abort();
      this.abortController = undefined;
    }
    if (this.isRunning) {
      this.setStatus('error', 'Execution interrupted');
    }
  }

  private persistCheckpoint(state: SessionSnapshotState): void {
    if (this.sessionManager.messages.length === 0) return;
    try {
      const usage = this.contextManager.getContextUsage(this.sessionManager.messages);
      this.sessionManager.save(this.workingDirectory, usage.usedTokens, this.name, state);
    } catch {
      // Checkpoint failures must never abort the active agent turn
    }
  }

  private closeDanglingToolCalls(reason: string): boolean {
    const messages = this.sessionManager.messages;
    if (messages.length === 0) return false;

    const answeredIds = new Set<string>();
    let idx = messages.length - 1;
    while (idx >= 0 && messages[idx].role === 'tool') {
      const tcId = messages[idx].tool_call_id;
      if (tcId) answeredIds.add(tcId);
      idx--;
    }

    if (idx < 0) return false;
    const candidate = messages[idx];
    if (candidate.role !== 'assistant' || !candidate.tool_calls || candidate.tool_calls.length === 0) {
      return false;
    }

    let appended = false;
    for (const tc of candidate.tool_calls) {
      if (!answeredIds.has(tc.id)) {
        this.sessionManager.addMessage({
          role: 'tool',
          name: tc.function.name,
          tool_call_id: tc.id,
          content: `[${reason}]`,
        });
        appended = true;
      }
    }
    return appended;
  }

  async run(userInput: string, callbacks: SessionInstanceCallbacks = {}): Promise<string> {
    this.abort(); // Clear any stale controller
    this.abortController = new AbortController();
    const signal = this.abortController.signal;

    this.setStatus('running');
    callbacks.onStatusChange?.('running');

    // 1. Add User message to session and checkpoint immediately as running
    this.sessionManager.addMessage({
      role: 'user',
      content: userInput,
    });
    this.updatedAt = Date.now();
    this.persistCheckpoint('running');

    const turnStartTime = Date.now();
    let turnPromptTokens = 0;
    let turnCompletionTokens = 0;
    let turnCachedTokens = 0;
    let turnReasoningTokens = 0;
    let hasTurnUsage = false;

    const executionPromise = (async () => {
      let currentStep = 0;
      let finalAssistantReply = '';
      let currentContent = '';
      let currentReasoning = '';
      let lastToolBatchSig = '';
      let consecutiveRepeatCount = 0;
      const toolBatchCounts = new Map<string, number>();
      let needsWrapUpReason: string | null = null;

      try {
        while (currentStep < this.maxSteps) {
          if (signal.aborted) {
            throw new Error('Task was cancelled');
          }

          currentStep++;

          // 2. Checkpoint auto-compaction (keeps Prompt Cache prefix stable between checkpoints)
          if (this.contextManager.shouldAutoCompact(this.sessionManager.messages)) {
            const compacted = await this.contextManager.compactHistorySmart(
              this.sessionManager.messages,
              this.llmClient,
              signal
            );
            if (compacted.summarizedMessagesCount > 0 || compacted.foldedToolOutputsCount > 0) {
              this.sessionManager.messages = compacted.compactedMessages;
            }
          }

          // Prepare context with immutable prefix & system prompt
          const messages = this.contextManager.prepareMessages(this.sessionManager.messages);

          // 3. Get tools allowed for current security mode
          const toolDefs = this.dispatcher.registry.getToolDefinitionsForMode(this.securityMode);

          // 4. Stream LLM Response
          currentContent = '';
          currentReasoning = '';
          let currentToolCalls: ToolCall[] | undefined;

          const stream = this.llmClient.chatStream(messages, {
            model: this.activeModel.id,
            tools: toolDefs.length > 0 ? toolDefs : undefined,
            thinkingEffort: this.thinkingEffort,
            signal,
          });

          for await (const event of stream) {
            if (signal.aborted) {
              throw new Error('Task was cancelled');
            }

            if (event.type === 'reasoning') {
              currentReasoning += event.delta;
              callbacks.onReasoningChunk?.(event.delta);
            } else if (event.type === 'text') {
              currentContent += event.delta;
              callbacks.onTextChunk?.(event.delta);
            } else if (event.type === 'tool_call_start') {
              this.currentAction = `calling ${event.name}`;
              callbacks.onToolCallStart?.(event.name, event.id);
            } else if (event.type === 'done') {
              currentContent = event.fullContent;
              currentReasoning = event.fullReasoning || '';
              currentToolCalls = event.toolCalls;
              if (event.usage) {
                hasTurnUsage = true;
                turnPromptTokens += event.usage.promptTokens;
                turnCompletionTokens += event.usage.completionTokens;
                turnCachedTokens += event.usage.cachedTokens;
                if (event.usage.reasoningTokens) {
                  turnReasoningTokens += event.usage.reasoningTokens;
                }
              }
            }
          }

          // 5. Record Assistant response in session
          const assistantMsg: ChatMessage = {
            role: 'assistant',
            content: currentContent || null,
            reasoning_content: currentReasoning || undefined,
            tool_calls: currentToolCalls && currentToolCalls.length > 0 ? currentToolCalls : undefined,
          };
          this.sessionManager.addMessage(assistantMsg);
          this.updatedAt = Date.now();

          finalAssistantReply = currentContent;

          // 6. If no tool calls were requested, we are done!
          if (!currentToolCalls || currentToolCalls.length === 0) {
            break;
          }

          // 6.5 Adaptive repetitive loop detection
          const batchSig = currentToolCalls
            .map((tc) => `${tc.function.name}:${(tc.function.arguments || '').trim()}`)
            .join('|');
          if (batchSig === lastToolBatchSig) {
            consecutiveRepeatCount++;
          } else {
            lastToolBatchSig = batchSig;
            consecutiveRepeatCount = 1;
          }
          const totalSigCount = (toolBatchCounts.get(batchSig) || 0) + 1;
          toolBatchCounts.set(batchSig, totalSigCount);

          const isHardLoop = consecutiveRepeatCount >= 4 || totalSigCount >= 5;
          const isSoftLoopWarning = !isHardLoop && (consecutiveRepeatCount === 3 || totalSigCount === 4);

          if (isHardLoop) {
            // Record synthetic tool responses so tool_call/tool pairs remain valid before wrap-up
            for (const tc of currentToolCalls) {
              this.sessionManager.addMessage({
                role: 'tool',
                name: tc.function.name,
                tool_call_id: tc.id,
                content:
                  '[Loop Guard] Repeated identical tool call blocked. Stop calling tools and summarize what you found and what is blocking progress.',
              });
            }
            needsWrapUpReason =
              'Loop guard triggered due to repeated identical tool calls. Provide a concise summary of progress and any blockers without calling tools.';
            break;
          }

          // 7. Execute all tool calls (concurrently when all tools in the batch are read-only/safe)
          const executionContext: ToolExecutionContext = {
            workingDirectory: this.workingDirectory,
            securityMode: this.securityMode,
            isWorkspaceTrusted: this.isWorkspaceTrusted,
            signal,
            onFileMutated: (record) => {
              this.fileChanges.record(record);
            },
            confirmAction: async (desc: string, details?: ConfirmActionDetails) => {
              this.setStatus('waiting_confirm', `confirming ${desc}`);
              callbacks.onStatusChange?.('waiting_confirm', desc);
              try {
                const confirmed = callbacks.onConfirm ? await callbacks.onConfirm(desc, details) : true;
                return confirmed;
              } finally {
                this.setStatus('running', `executing tool`);
                callbacks.onStatusChange?.('running');
              }
            },
          };

          const canRunInParallel =
            currentToolCalls.length > 1 &&
            currentToolCalls.every((tc) => {
              const registered = this.dispatcher.registry.getTool(tc.function.name);
              return registered?.securityLevel === 'safe';
            });

          const dispatchResults = canRunInParallel
            ? await Promise.all(
                currentToolCalls.map((tc) => {
                  this.currentAction = `calling ${tc.function.name}`;
                  return this.dispatcher.dispatch(
                    tc.function.name,
                    tc.function.arguments,
                    executionContext
                  );
                })
              )
            : await (async () => {
                const sequential = [];
                for (const tc of currentToolCalls) {
                  if (signal.aborted) {
                    throw new Error('Task was cancelled');
                  }
                  this.currentAction = `calling ${tc.function.name}`;
                  sequential.push(
                    await this.dispatcher.dispatch(
                      tc.function.name,
                      tc.function.arguments,
                      executionContext
                    )
                  );
                }
                return sequential;
              })();

          for (let i = 0; i < currentToolCalls.length; i++) {
            const tc = currentToolCalls[i];
            const dispatchResult = dispatchResults[i];
            const toolName = tc.function.name;

            this.tracker.recordToolCall(
              toolName,
              dispatchResult.durationMs,
              dispatchResult.result.success
            );

            callbacks.onToolCallResult?.(
              toolName,
              dispatchResult.result.output,
              dispatchResult.durationMs,
              dispatchResult.result.success
            );

            let toolOutput = dispatchResult.result.output;
            if (isSoftLoopWarning && i === currentToolCalls.length - 1) {
              toolOutput +=
                '\n\n[Loop Guard Warning] You have repeated this exact tool call multiple times. Change your approach or provide your final answer.';
            }

            // Record tool output in session
            const toolMsg: ChatMessage = {
              role: 'tool',
              name: toolName,
              tool_call_id: tc.id,
              content: toolOutput,
            };
            this.sessionManager.addMessage(toolMsg);
            this.updatedAt = Date.now();
          }

          // Step-level atomic checkpoint after tool batch completes (valid tool_call/tool pairs)
          this.persistCheckpoint('running');

          if (currentStep >= this.maxSteps) {
            needsWrapUpReason = `Reached the maximum step limit (${this.maxSteps}). Summarize what has been accomplished and what remains without calling additional tools.`;
          }
        }

        // 8. Graceful tool-less wrap-up if loop hit maxSteps or hard loop guard
        if (needsWrapUpReason && !signal.aborted) {
          const wrapUpMessages: ChatMessage[] = [
            ...this.contextManager.prepareMessages(this.sessionManager.messages),
            {
              role: 'user',
              content: `[System Notice] ${needsWrapUpReason}`,
            },
          ];

          currentContent = '';
          currentReasoning = '';

          const wrapUpStream = this.llmClient.chatStream(wrapUpMessages, {
            model: this.activeModel.id,
            tools: undefined,
            thinkingEffort: this.thinkingEffort,
            signal,
          });

          for await (const event of wrapUpStream) {
            if (signal.aborted) {
              throw new Error('Task was cancelled');
            }
            if (event.type === 'reasoning') {
              currentReasoning += event.delta;
              callbacks.onReasoningChunk?.(event.delta);
            } else if (event.type === 'text') {
              currentContent += event.delta;
              callbacks.onTextChunk?.(event.delta);
            } else if (event.type === 'done') {
              currentContent = event.fullContent;
              currentReasoning = event.fullReasoning || '';
              if (event.usage) {
                hasTurnUsage = true;
                turnPromptTokens += event.usage.promptTokens;
                turnCompletionTokens += event.usage.completionTokens;
                turnCachedTokens += event.usage.cachedTokens;
                if (event.usage.reasoningTokens) {
                  turnReasoningTokens += event.usage.reasoningTokens;
                }
              }
            }
          }

          if (currentContent || currentReasoning) {
            this.sessionManager.addMessage({
              role: 'assistant',
              content: currentContent || '[Max steps reached]',
              reasoning_content: currentReasoning || undefined,
            });
            this.updatedAt = Date.now();
            finalAssistantReply = currentContent;
          }
        }

        // Auto-save snapshot as idle after normal turn completion
        this.persistCheckpoint('idle');

        const turnDurationMs = Date.now() - turnStartTime;
        const finalTurnUsage: TokenUsage | undefined = hasTurnUsage
          ? {
              promptTokens: turnPromptTokens,
              completionTokens: turnCompletionTokens,
              totalTokens: turnPromptTokens + turnCompletionTokens,
              cachedTokens: turnCachedTokens,
              cacheHitRate:
                turnPromptTokens > 0
                  ? Math.round((turnCachedTokens / turnPromptTokens) * 1000) / 10
                  : 0,
              reasoningTokens: turnReasoningTokens > 0 ? turnReasoningTokens : undefined,
            }
          : undefined;

        this.tracker.recordTurn(
          finalTurnUsage,
          turnDurationMs,
          this.activeModel.id,
          this.llmClient.config.provider
        );
        callbacks.onTurnCompleted?.({
          durationMs: turnDurationMs,
          usage: finalTurnUsage,
          cost: this.tracker.getLastTurn()?.cost,
          modelId: this.activeModel.id,
        });

        this.setStatus('done');
        callbacks.onStatusChange?.('done');
        callbacks.onCompleted?.(finalAssistantReply);

        return finalAssistantReply;
      } catch (err: any) {
        const turnDurationMs = Date.now() - turnStartTime;
        const finalTurnUsage: TokenUsage | undefined = hasTurnUsage
          ? {
              promptTokens: turnPromptTokens,
              completionTokens: turnCompletionTokens,
              totalTokens: turnPromptTokens + turnCompletionTokens,
              cachedTokens: turnCachedTokens,
              cacheHitRate:
                turnPromptTokens > 0
                  ? Math.round((turnCachedTokens / turnPromptTokens) * 1000) / 10
                  : 0,
              reasoningTokens: turnReasoningTokens > 0 ? turnReasoningTokens : undefined,
            }
          : undefined;

        this.tracker.recordTurn(
          finalTurnUsage,
          turnDurationMs,
          this.activeModel.id,
          this.llmClient.config.provider
        );
        callbacks.onTurnCompleted?.({
          durationMs: turnDurationMs,
          usage: finalTurnUsage,
          cost: this.tracker.getLastTurn()?.cost,
          modelId: this.activeModel.id,
        });

        const isCancelled = signal.aborted || err.name === 'AbortError' || err.message?.includes('cancelled') || err.message?.includes('aborted');
        if (isCancelled) {
          this.closeDanglingToolCalls('Interrupted by user');
          const assistantText = currentContent
            ? `${currentContent} [Interrupted]`
            : (currentReasoning ? `[Interrupted during reasoning]` : `[Interrupted by user]`);

          const partialMsg: ChatMessage = {
            role: 'assistant',
            content: assistantText,
            reasoning_content: currentReasoning || undefined,
          };
          this.sessionManager.addMessage(partialMsg);
          this.updatedAt = Date.now();
          this.persistCheckpoint('interrupted');

          this.setStatus('ready', 'cancelled');
          callbacks.onStatusChange?.('ready');
          return currentContent || '';
        }

        this.closeDanglingToolCalls('Execution error');
        this.persistCheckpoint('error');

        this.setStatus('error', err.message || String(err));
        callbacks.onStatusChange?.('error', err.message);
        callbacks.onError?.(err);
        throw err;
      } finally {
        this.abortController = undefined;
      }
    })();

    this.runningPromise = executionPromise;
    return executionPromise;
  }
}
