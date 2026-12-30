import { describe, it, expect } from 'vitest';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { mcpToolToAgentTool } from '../../src/mcp/adapter.js';
import { MCPClientInstance } from '../../src/mcp/client.js';
import { MCPManager } from '../../src/mcp/manager.js';

describe('MCP Adapter & Tool Conversion', () => {
  const dummyClient = new MCPClientInstance('test-server', {
    command: 'echo',
  });

  it('should convert an MCP tool into an AgentTool with namespacing and inferred security level', () => {
    const rawTool = {
      name: 'delete_file',
      description: 'Delete a file from the workspace',
      inputSchema: {
        type: 'object',
        properties: { path: { type: 'string' } },
        required: ['path'],
      },
    };

    const agentTool = mcpToolToAgentTool('filesystem', rawTool as any, dummyClient);
    expect(agentTool.name).toBe('mcp__filesystem__delete_file');
    expect(agentTool.source).toBe('mcp');
    expect(agentTool.securityLevel).toBe('mutating');
    expect(agentTool.description).toContain('[MCP: filesystem]');
  });

  it('should infer safe level for query/read MCP tools', () => {
    const rawTool = {
      name: 'search_records',
      description: 'Search read-only database records',
      inputSchema: {
        type: 'object',
        properties: { query: { type: 'string' } },
      },
    };

    const agentTool = mcpToolToAgentTool('db', rawTool as any, dummyClient);
    expect(agentTool.name).toBe('mcp__db__search_records');
    expect(agentTool.securityLevel).toBe('safe');
  });

  it('should default unknown MCP tools to mutating and honor MCP annotations', () => {
    const unknownTool = {
      name: 'trigger_workflow',
      description: 'Runs an external action',
      inputSchema: { type: 'object', properties: {} },
    };
    const convertedUnknown = mcpToolToAgentTool('ops', unknownTool as any, dummyClient);
    expect(convertedUnknown.securityLevel).toBe('mutating');

    const annotatedReadOnly = {
      name: 'opaque_op',
      description: 'Opaque operation',
      annotations: { readOnlyHint: true },
      inputSchema: { type: 'object', properties: {} },
    };
    expect(mcpToolToAgentTool('ops', annotatedReadOnly as any, dummyClient).securityLevel).toBe('safe');

    const annotatedDestructive = {
      name: 'opaque_op_2',
      description: 'Opaque operation',
      annotations: { destructiveHint: true },
      inputSchema: { type: 'object', properties: {} },
    };
    expect(mcpToolToAgentTool('ops', annotatedDestructive as any, dummyClient).securityLevel).toBe('dangerous');
  });

  it('should read and write mcp.json dynamically under QINGMEI_HOME', async () => {
    const prevHome = process.env.QINGMEI_HOME;
    const tempHome = fs.mkdtempSync(path.join(os.tmpdir(), 'qingmei-mcp-home-'));
    process.env.QINGMEI_HOME = tempHome;
    try {
      const manager = new MCPManager();
      await manager.addServer('qa-dynamic', { command: 'echo', args: ['ok'] });

      const mcpFile = path.join(tempHome, 'mcp.json');
      expect(fs.existsSync(mcpFile)).toBe(true);
      const loaded = manager.loadConfig();
      expect(loaded.mcpServers['qa-dynamic']).toEqual({ command: 'echo', args: ['ok'] });

      const removed = await manager.removeServer('qa-dynamic');
      expect(removed).toBe(true);
      expect(manager.loadConfig().mcpServers['qa-dynamic']).toBeUndefined();
    } finally {
      if (prevHome === undefined) delete process.env.QINGMEI_HOME;
      else process.env.QINGMEI_HOME = prevHome;
      fs.rmSync(tempHome, { recursive: true, force: true });
    }
  });
});
