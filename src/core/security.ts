import { AgentTool, ToolExecutionContext, ConfirmActionDetails } from '../tools/types.js';
import { isPathContained } from './security/trust.js';
import { buildEditDiffPreview, buildWriteDiffPreview } from './diff.js';

export interface SecurityCheckResult {
  allowed: boolean;
  reason?: string;
}

export type ShellCommandRisk = 'normal' | 'high' | 'blocked';

export interface ShellRiskAssessment {
  risk: ShellCommandRisk;
  reason?: string;
}

const BLOCKED_SHELL_PATTERNS: Array<{ pattern: RegExp; reason: string }> = [
  {
    pattern: /(^|[;&|]\s*)rm\s+-[a-zA-Z]*r[a-zA-Z]*f[a-zA-Z]*\s+(\/(\s|$|\*)|~(\s|$|\/)|\$HOME(\s|$|\/))/,
    reason: 'Destructive recursive deletion targeting root or home directory is blocked.',
  },
  {
    pattern: /(^|[;&|]\s*)rm\s+-[a-zA-Z]*f[a-zA-Z]*r[a-zA-Z]*\s+(\/(\s|$|\*)|~(\s|$|\/)|\$HOME(\s|$|\/))/,
    reason: 'Destructive recursive deletion targeting root or home directory is blocked.',
  },
  {
    pattern: /:\(\)\s*\{\s*:\s*\|\s*:\s*&\s*\}\s*;\s*:/,
    reason: 'Fork bomb pattern detected and blocked.',
  },
  {
    pattern: /(^|[;&|]\s*)(mkfs(\.[a-z0-9]+)?|fdisk|parted)\b/i,
    reason: 'Disk formatting/partitioning command is blocked.',
  },
  {
    pattern: /(^|[;&|]\s*)dd\b.*\bof=\/dev\/(sd|hd|nvme|disk)/i,
    reason: 'Raw block device write via dd is blocked.',
  },
  {
    pattern: />\s*\/dev\/(sd|hd|nvme|disk)/i,
    reason: 'Direct redirection to raw block device is blocked.',
  },
];

const HIGH_RISK_SHELL_PATTERNS: Array<{ pattern: RegExp; reason: string }> = [
  {
    pattern: /(^|[;&|]\s*)sudo\b/,
    reason: 'Elevated privilege execution (sudo)',
  },
  {
    pattern: /(curl|wget)\b.*\|\s*(sh|bash|zsh)\b/,
    reason: 'Piping remote script directly into shell',
  },
  {
    pattern: /(^|[;&|]\s*)git\s+push\b.*(--force|-f\b)/,
    reason: 'Force pushing to git remote',
  },
  {
    pattern: /(^|[;&|]\s*)git\s+reset\s+--hard\b/,
    reason: 'Hard git reset (may discard uncommitted work)',
  },
  {
    pattern: /(^|[;&|]\s*)rm\s+-[a-zA-Z]*(r[a-zA-Z]*f|f[a-zA-Z]*r)\b/,
    reason: 'Recursive forced deletion (rm -rf)',
  },
  {
    pattern: /(^|[;&|]\s*)chmod\s+(-R\s+)?777\b/,
    reason: 'Setting world-writable permissions (chmod 777)',
  },
];

export function assessShellCommandRisk(command: string): ShellRiskAssessment {
  const normalized = command.trim();
  if (!normalized) {
    return { risk: 'normal' };
  }

  for (const rule of BLOCKED_SHELL_PATTERNS) {
    if (rule.pattern.test(normalized)) {
      return { risk: 'blocked', reason: rule.reason };
    }
  }

  for (const rule of HIGH_RISK_SHELL_PATTERNS) {
    if (rule.pattern.test(normalized)) {
      return { risk: 'high', reason: rule.reason };
    }
  }

  return { risk: 'normal' };
}

function extractCommandPrefix(command: string): string {
  const trimmed = command.trim();
  if (!trimmed) return '';
  const parts = trimmed.split(/\s+/);
  // Use first two tokens for subcommand CLIs like "npm test", "git status"
  if (parts.length >= 2 && !parts[1].startsWith('-')) {
    return `${parts[0]} ${parts[1]}`;
  }
  return parts[0];
}

export class SecurityGuard {
  private sessionApprovedTools: Set<string> = new Set();
  private sessionApprovedCommandPrefixes: Set<string> = new Set();

  constructor() {}

  /**
   * Check whether a tool call is permitted under the current mode and workspace trust status
   */
  async checkPermission(
    tool: AgentTool,
    args: Record<string, any>,
    context: ToolExecutionContext
  ): Promise<SecurityCheckResult> {
    const mode = context.securityMode;
    const isTrusted = context.isWorkspaceTrusted !== false;

    // 0. Path Sandboxing Check (with canonical symlink resolution)
    const pathArg =
      args.path || args.filePath || args.file_path || args.dirPath || args.targetPath || args.cwd;
    if (typeof pathArg === 'string' && context.workingDirectory) {
      if (!isPathContained(pathArg, context.workingDirectory)) {
        if (tool.securityLevel !== 'safe') {
          return {
            allowed: false,
            reason: `Security Alert: Path traversal blocked. Cannot mutate file outside workspace: "${pathArg}".`,
          };
        }
        if (!isTrusted) {
          return {
            allowed: false,
            reason: `Security Alert: Accessing file outside untrusted workspace is blocked: "${pathArg}".`,
          };
        }
      }
    }

    // 0.5 Catastrophic Shell Command Hard-Block (applies even in auto mode)
    let shellRisk: ShellRiskAssessment = { risk: 'normal' };
    if (tool.name === 'run_command' && typeof args.command === 'string') {
      shellRisk = assessShellCommandRisk(args.command);
      if (shellRisk.risk === 'blocked') {
        return {
          allowed: false,
          reason: `Security Alert: ${shellRisk.reason}`,
        };
      }
    }

    // 1. Untrusted Workspace Restriction: Mutating tools strictly blocked unless trusted
    if (!isTrusted && tool.securityLevel !== 'safe') {
      return {
        allowed: false,
        reason: `Execution blocked: Current workspace is untrusted. Use "/trust" to trust this workspace and enable mutating tools.`,
      };
    }

    // 2. Chat Mode: No tools permitted
    if (mode === 'chat') {
      return {
        allowed: false,
        reason: 'Execution blocked: Agent is currently in [chat] mode with all tools disabled.',
      };
    }

    // 3. ReadOnly Mode: Only 'safe' tools allowed
    if (mode === 'readonly') {
      if (tool.securityLevel !== 'safe') {
        return {
          allowed: false,
          reason: `Execution blocked: Tool '${tool.name}' is a mutating/system tool, not permitted in [readonly] mode.`,
        };
      }
      return { allowed: true };
    }

    // 4. Auto Mode: Everything allowed (in trusted workspace, excluding hard-blocked commands)
    if (mode === 'auto') {
      return { allowed: true };
    }

    // 5. Interactive Mode:
    // Safe tools are allowed automatically
    if (tool.securityLevel === 'safe') {
      return { allowed: true };
    }

    // Check session approvals (never bypass confirmation for high-risk shell commands)
    if (tool.name === 'run_command') {
      const cmdStr = typeof args.command === 'string' ? args.command : '';
      const prefix = extractCommandPrefix(cmdStr);
      if (
        shellRisk.risk === 'normal' &&
        (this.sessionApprovedCommandPrefixes.has(prefix) ||
          this.sessionApprovedTools.has('run_command'))
      ) {
        return { allowed: true };
      }
    } else if (this.sessionApprovedTools.has(tool.name)) {
      return { allowed: true };
    }

    // If confirmation callback is provided, prompt user
    if (context.confirmAction) {
      let desc: string;
      let details: ConfirmActionDetails | undefined;

      if (tool.name === 'run_command') {
        const riskTag = shellRisk.risk === 'high' ? ` [HIGH RISK: ${shellRisk.reason}]` : '';
        desc = `Execute shell command${riskTag}: "${args.command}"`;
      } else if (
        tool.name === 'edit_file' &&
        typeof args.path === 'string' &&
        typeof args.oldText === 'string' &&
        typeof args.newText === 'string'
      ) {
        const preview = buildEditDiffPreview(
          args.path,
          args.oldText,
          args.newText,
          context.workingDirectory,
          Boolean(args.replaceAll)
        );
        desc = preview.summary;
        details = {
          toolName: tool.name,
          title: preview.title,
          summary: preview.summary,
          diffLines: preview.lines,
        };
      } else if (
        tool.name === 'write_file' &&
        typeof args.path === 'string' &&
        typeof args.content === 'string'
      ) {
        const preview = buildWriteDiffPreview(
          args.path,
          args.content,
          context.workingDirectory
        );
        desc = preview.summary;
        details = {
          toolName: tool.name,
          title: preview.title,
          summary: preview.summary,
          diffLines: preview.lines,
        };
      } else {
        desc = `Call mutating tool: ${tool.name} (${JSON.stringify(args)})`;
      }

      const approved = await context.confirmAction(desc, details);
      if (approved) {
        return { allowed: true };
      }
      return {
        allowed: false,
        reason: 'User denied permission to execute this action.',
      };
    }

    return { allowed: true };
  }

  approveForSession(toolName: string): void {
    this.sessionApprovedTools.add(toolName);
  }

  approveCommandPrefix(commandOrPrefix: string): void {
    const prefix = extractCommandPrefix(commandOrPrefix);
    if (prefix) {
      this.sessionApprovedCommandPrefixes.add(prefix);
    }
  }

  clearSessionApprovals(): void {
    this.sessionApprovedTools.clear();
    this.sessionApprovedCommandPrefixes.clear();
  }
}
