import { Tool as MCPTool } from '@modelcontextprotocol/sdk/types.js';
import { AgentTool, ToolSecurityLevel } from '../tools/types.js';
import { MCPClientInstance } from './client.js';

interface MCPToolAnnotations {
  readOnlyHint?: boolean;
  destructiveHint?: boolean;
  idempotentHint?: boolean;
  openWorldHint?: boolean;
}

export function inferMcpSecurityLevel(
  name: string,
  description?: string,
  annotations?: MCPToolAnnotations
): ToolSecurityLevel {
  // 1. Honor explicit MCP tool annotations first
  if (annotations?.destructiveHint === true) {
    return 'dangerous';
  }
  if (annotations?.readOnlyHint === true) {
    return 'safe';
  }

  const text = `${name} ${description || ''}`.toLowerCase().replace(/[_-]+/g, ' ');

  // 2. Explicit dangerous operations
  if (
    /\b(exec|execute|command|shell|bash|terminal|destroy|drop|eval|sudo|shutdown|reboot)\b/.test(text)
  ) {
    return 'dangerous';
  }

  // 3. Explicit mutating operations
  if (
    /\b(write|create|update|delete|remove|edit|modify|insert|post|patch|put|send|publish|deploy|commit|push|set|upsert|mutate|reset|clear)\b/.test(
      text
    )
  ) {
    return 'mutating';
  }

  // 4. Explicit read-only / query operations
  if (
    /\b(read|get|list|search|find|query|fetch|lookup|inspect|describe|show|view|check|status|info|count|readonly)\b/.test(
      text
    )
  ) {
    return 'safe';
  }

  // 5. Least-privilege default: unknown external MCP tools require confirmation
  return 'mutating';
}

export function mcpToolToAgentTool(
  serverName: string,
  mcpTool: MCPTool,
  client: MCPClientInstance
): AgentTool {
  const toolName = `mcp__${serverName}__${mcpTool.name}`;
  const annotations = (mcpTool as any).annotations as MCPToolAnnotations | undefined;
  const securityLevel = inferMcpSecurityLevel(mcpTool.name, mcpTool.description, annotations);

  return {
    name: toolName,
    description: `[MCP: ${serverName}] ${mcpTool.description || mcpTool.name}`,
    parameters: (mcpTool.inputSchema as Record<string, any>) || { type: 'object', properties: {} },
    source: 'mcp',
    securityLevel,
    execute: async (args) => {
      try {
        const response = await client.callTool(mcpTool.name, args);
        const isError = (response as any).isError;

        let outputText = '';
        if (response.content && Array.isArray(response.content)) {
          outputText = response.content
            .map((item: any) => {
              if (item.type === 'text') return item.text;
              if (item.type === 'image') return `[Image: ${item.mimeType}]`;
              if (item.type === 'resource') return `[Resource: ${item.resource?.uri}]`;
              return JSON.stringify(item);
            })
            .join('\n');
        } else {
          outputText = JSON.stringify(response);
        }

        return {
          success: !isError,
          output: outputText.trim() || '(empty response)',
          error: isError ? outputText : undefined,
        };
      } catch (err: any) {
        return {
          success: false,
          output: `MCP Tool call failed: ${err.message}`,
          error: String(err),
        };
      }
    },
  };
}
