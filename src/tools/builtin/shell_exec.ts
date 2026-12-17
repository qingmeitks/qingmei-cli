import { execa } from 'execa';
import { AgentTool } from '../types.js';

const MAX_OUTPUT_BYTES = 30 * 1024;

function truncateUtf8ByBytes(str: string, maxBytes: number): { text: string; truncated: boolean } {
  const buf = Buffer.from(str, 'utf-8');
  if (buf.length <= maxBytes) {
    return { text: str, truncated: false };
  }
  const sliced = buf.subarray(0, maxBytes).toString('utf-8');
  return {
    text: sliced + '\n\n[... Output truncated due to size limit ...]',
    truncated: true,
  };
}

export const runCommandTool: AgentTool = {
  name: 'run_command',
  description: 'Execute a shell command in the current workspace directory. Returns stdout, stderr, and exit code.',
  source: 'builtin',
  securityLevel: 'dangerous',
  parameters: {
    type: 'object',
    properties: {
      command: {
        type: 'string',
        description: 'The shell command to execute',
      },
      timeoutMs: {
        type: 'number',
        description: 'Command execution timeout in milliseconds (default: 60000)',
      },
    },
    required: ['command'],
  },
  execute: async (args, context) => {
    const timeout = args.timeoutMs || 60000;

    if (context.signal?.aborted) {
      return {
        success: false,
        output: 'Command cancelled before execution.',
        error: 'ABORTED',
      };
    }

    try {
      const subprocess = execa({
        shell: true,
        cwd: context.workingDirectory,
        timeout,
        reject: false,
        all: true,
        cancelSignal: context.signal,
      })`${args.command}`;

      const result = await subprocess;

      if (result.isCanceled || context.signal?.aborted) {
        return {
          success: false,
          output: 'Command was cancelled by user.',
          error: 'ABORTED',
          metadata: {
            canceled: true,
            durationMs: (result as any).durationMs,
          },
        };
      }

      if (result.timedOut) {
        const partial = result.all || result.stdout || result.stderr || '';
        const { text } = truncateUtf8ByBytes(partial, MAX_OUTPUT_BYTES);
        return {
          success: false,
          output: `Command timed out after ${timeout}ms.${text ? `\n\nPartial output:\n${text.trim()}` : ''}`,
          error: 'TIMEOUT',
          metadata: {
            timedOut: true,
            durationMs: (result as any).durationMs,
          },
        };
      }

      const rawOutput = result.all || result.stdout || result.stderr || '(no output)';
      const { text: output, truncated } = truncateUtf8ByBytes(rawOutput, MAX_OUTPUT_BYTES);

      return {
        success: result.exitCode === 0,
        output: output.trim(),
        error: result.exitCode !== 0 ? `Process exited with code ${result.exitCode}` : undefined,
        metadata: {
          exitCode: result.exitCode,
          truncated,
          durationMs: (result as any).durationMs,
        },
      };
    } catch (err: any) {
      if (err?.isCanceled || context.signal?.aborted) {
        return {
          success: false,
          output: 'Command was cancelled by user.',
          error: 'ABORTED',
        };
      }
      return {
        success: false,
        output: `Command failed: ${err.message}`,
        error: String(err),
      };
    }
  },
};
