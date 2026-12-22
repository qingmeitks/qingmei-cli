import { ToolDefinition } from '../core/llm/types.js';
import { DiffLine } from '../core/diff.js';
import { FileChangeRecord } from '../core/undo.js';

export type ToolSecurityLevel = 'safe' | 'mutating' | 'dangerous';

export interface ConfirmActionDetails {
  toolName: string;
  title?: string;
  summary?: string;
  diffLines?: DiffLine[];
}

export interface ToolExecutionContext {
  workingDirectory: string;
  securityMode: 'interactive' | 'auto' | 'readonly' | 'chat';
  isWorkspaceTrusted?: boolean;
  signal?: AbortSignal;
  confirmAction?: (description: string, details?: ConfirmActionDetails) => Promise<boolean>;
  onFileMutated?: (record: Omit<FileChangeRecord, 'id' | 'timestamp'>) => void;
}


export interface ToolExecutionResult {
  success: boolean;
  output: string;
  error?: string;
  metadata?: Record<string, any>;
}

export interface AgentTool {
  name: string;
  description: string;
  parameters: Record<string, any>;
  source: 'builtin' | 'mcp' | 'skill';
  securityLevel: ToolSecurityLevel;
  execute: (args: Record<string, any>, context: ToolExecutionContext) => Promise<ToolExecutionResult>;
}

export function toToolDefinition(tool: AgentTool): ToolDefinition {
  return {
    type: 'function',
    function: {
      name: tool.name,
      description: tool.description,
      parameters: tool.parameters,
    },
  };
}
