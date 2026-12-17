import path from 'path';
import { ToolRegistry } from '../tools/registry.js';
import { ToolExecutionContext, ToolExecutionResult } from '../tools/types.js';
import { SecurityGuard } from './security.js';
import { resolveCanonicalPath } from './security/trust.js';

export interface DispatchResult {
  toolName: string;
  args: Record<string, any>;
  result: ToolExecutionResult;
  durationMs: number;
}

export class ToolDispatcher {
  public registry: ToolRegistry;
  public security: SecurityGuard;
  private fileMutationLocks: Map<string, Promise<void>> = new Map();

  constructor(registry?: ToolRegistry, security?: SecurityGuard) {
    this.registry = registry || new ToolRegistry();
    this.security = security || new SecurityGuard();
  }

  /**
   * Serialize mutating operations targeting the exact same canonical file path
   * so concurrent sessions in MultiSessionPool cannot interleave writes/edits.
   */
  private async withFileLock<T>(lockKey: string, fn: () => Promise<T>): Promise<T> {
    const previous = this.fileMutationLocks.get(lockKey) ?? Promise.resolve();
    let release!: () => void;
    const current = new Promise<void>((resolve) => {
      release = resolve;
    });

    const tail = previous.then(() => current);
    this.fileMutationLocks.set(lockKey, tail);

    await previous;
    try {
      return await fn();
    } finally {
      release();
      if (this.fileMutationLocks.get(lockKey) === tail) {
        this.fileMutationLocks.delete(lockKey);
      }
    }
  }

  private resolveMutationLockKey(
    securityLevel: string,
    args: Record<string, any>,
    workingDirectory: string
  ): string | null {
    if (securityLevel !== 'mutating') return null;
    const rawPath = args.path || args.filePath || args.file_path || args.targetPath;
    if (typeof rawPath !== 'string' || !rawPath.trim()) return null;
    const abs = path.isAbsolute(rawPath)
      ? path.resolve(rawPath)
      : path.resolve(workingDirectory, rawPath);
    return resolveCanonicalPath(abs);
  }

  async dispatch(
    toolName: string,
    argsJson: string | Record<string, any>,
    context: ToolExecutionContext
  ): Promise<DispatchResult> {
    const startTime = Date.now();

    // 1. Find tool
    const tool = this.registry.getTool(toolName);
    if (!tool) {
      return {
        toolName,
        args: typeof argsJson === 'string' ? {} : argsJson,
        result: {
          success: false,
          output: `Error: Tool '${toolName}' not found. Available tools: ${this.registry
            .getToolsForMode(context.securityMode)
            .map((t) => t.name)
            .join(', ')}`,
          error: 'TOOL_NOT_FOUND',
        },
        durationMs: Date.now() - startTime,
      };
    }

    // 2. Parse arguments
    let args: Record<string, any> = {};
    try {
      args = typeof argsJson === 'string' ? (argsJson ? JSON.parse(argsJson) : {}) : argsJson;
    } catch (err: any) {
      return {
        toolName,
        args: {},
        result: {
          success: false,
          output: `Error: Failed to parse tool arguments as JSON: ${err.message}. Raw: ${argsJson}`,
          error: 'JSON_PARSE_ERROR',
        },
        durationMs: Date.now() - startTime,
      };
    }

    // 3. Check security permission
    const permission = await this.security.checkPermission(tool, args, context);
    if (!permission.allowed) {
      return {
        toolName,
        args,
        result: {
          success: false,
          output: permission.reason || 'Permission denied.',
          error: 'PERMISSION_DENIED',
        },
        durationMs: Date.now() - startTime,
      };
    }

    // 4. Execute tool (serialized per target file path for mutating tools)
    const lockKey = this.resolveMutationLockKey(tool.securityLevel, args, context.workingDirectory);
    const runTool = async (): Promise<DispatchResult> => {
      try {
        const result = await tool.execute(args, context);
        return {
          toolName,
          args,
          result,
          durationMs: Date.now() - startTime,
        };
      } catch (err: any) {
        return {
          toolName,
          args,
          result: {
            success: false,
            output: `Tool execution threw an exception: ${err.message || String(err)}`,
            error: String(err),
          },
          durationMs: Date.now() - startTime,
        };
      }
    };

    return lockKey ? this.withFileLock(lockKey, runTool) : runTool();
  }
}
