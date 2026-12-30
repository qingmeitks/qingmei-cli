import path from 'path';
import os from 'os';
import { QingmeiConfig } from './types.js';

export function getQingmeiHome(): string {
  return process.env.QINGMEI_HOME || path.join(os.homedir(), '.qingmei');
}

export function getConfigPath(): string {
  return process.env.QINGMEI_CONFIG_PATH || path.join(getQingmeiHome(), 'config.json');
}

export function getMcpConfigPath(): string {
  return path.join(getQingmeiHome(), 'mcp.json');
}

export function getSessionsDir(): string {
  return path.join(getQingmeiHome(), 'sessions');
}

export function getSkillsDir(): string {
  return path.join(getQingmeiHome(), 'skills');
}

export function getExportDir(): string {
  return path.join(getQingmeiHome(), 'export');
}

export function getGlobalInstructionsPath(): string {
  return path.join(getQingmeiHome(), 'QINGMEI.md');
}

export function getGlobalAgentsPath(): string {
  return path.join(getQingmeiHome(), 'AGENTS.md');
}

export const QINGMEI_HOME = path.join(os.homedir(), '.qingmei');
export const CONFIG_PATH = path.join(QINGMEI_HOME, 'config.json');
export const MCP_CONFIG_PATH = path.join(QINGMEI_HOME, 'mcp.json');
export const SKILLS_DIR = path.join(QINGMEI_HOME, 'skills');
export const SESSIONS_DIR = path.join(QINGMEI_HOME, 'sessions');
export const EXPORT_DIR = path.join(QINGMEI_HOME, 'export');
export const GLOBAL_INSTRUCTIONS_PATH = path.join(QINGMEI_HOME, 'QINGMEI.md');
export const GLOBAL_AGENTS_PATH = path.join(QINGMEI_HOME, 'AGENTS.md');


export interface ProviderDefinition {
  id: string;
  name: string;
  defaultBaseUrl: string;
  apiKeyEnvName: string;
  baseUrlEnvName?: string;
  requiresApiKey: boolean;
  is1MSupported?: boolean;
}

export const SUPPORTED_PROVIDERS: ProviderDefinition[] = [
  {
    id: 'deepseek',
    name: 'DeepSeek',
    defaultBaseUrl: 'https://api.deepseek.com/v1',
    apiKeyEnvName: 'DEEPSEEK_API_KEY',
    baseUrlEnvName: 'DEEPSEEK_BASE_URL',
    requiresApiKey: true,
    is1MSupported: true,
  },
  {
    id: 'gemini',
    name: 'Google Gemini',
    defaultBaseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai/',
    apiKeyEnvName: 'GEMINI_API_KEY',
    baseUrlEnvName: 'GEMINI_BASE_URL',
    requiresApiKey: true,
    is1MSupported: true,
  },
  {
    id: 'openai',
    name: 'OpenAI',
    defaultBaseUrl: 'https://api.openai.com/v1',
    apiKeyEnvName: 'OPENAI_API_KEY',
    baseUrlEnvName: 'OPENAI_BASE_URL',
    requiresApiKey: true,
    is1MSupported: true,
  },
  {
    id: 'grok',
    name: 'Grok / xAI',
    defaultBaseUrl: 'https://api.x.ai/v1',
    apiKeyEnvName: 'XAI_API_KEY',
    baseUrlEnvName: 'XAI_BASE_URL',
    requiresApiKey: true,
    is1MSupported: true,
  },
  {
    id: 'glm',
    name: 'GLM / 智谱 AI',
    defaultBaseUrl: 'https://open.bigmodel.cn/api/paas/v4/',
    apiKeyEnvName: 'ZHIPU_API_KEY',
    baseUrlEnvName: 'ZHIPU_BASE_URL',
    requiresApiKey: true,
    is1MSupported: true,
  },
  {
    id: 'qwen',
    name: 'Qwen / DashScope (通义千问)',
    defaultBaseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1',
    apiKeyEnvName: 'DASHSCOPE_API_KEY',
    baseUrlEnvName: 'DASHSCOPE_BASE_URL',
    requiresApiKey: true,
    is1MSupported: true,
  },
  {
    id: 'anthropic',
    name: 'Anthropic / Claude',
    defaultBaseUrl: 'https://api.anthropic.com/v1',
    apiKeyEnvName: 'ANTHROPIC_API_KEY',
    baseUrlEnvName: 'ANTHROPIC_BASE_URL',
    requiresApiKey: true,
    is1MSupported: true,
  },
  {
    id: 'moonshot',
    name: 'Moonshot / Kimi (月之暗面)',
    defaultBaseUrl: 'https://api.moonshot.cn/v1',
    apiKeyEnvName: 'MOONSHOT_API_KEY',
    baseUrlEnvName: 'MOONSHOT_BASE_URL',
    requiresApiKey: true,
    is1MSupported: true,
  },
  {
    id: 'minimax',
    name: 'MiniMax',
    defaultBaseUrl: 'https://api.minimax.io/v1',
    apiKeyEnvName: 'MINIMAX_API_KEY',
    baseUrlEnvName: 'MINIMAX_BASE_URL',
    requiresApiKey: true,
    is1MSupported: true,
  },
  {
    id: 'hunyuan',
    name: 'Hunyuan / 腾讯混元 (HY)',
    defaultBaseUrl: 'https://tokenhub.tencentmaas.com/v1',
    apiKeyEnvName: 'HUNYUAN_API_KEY',
    baseUrlEnvName: 'HUNYUAN_BASE_URL',
    requiresApiKey: true,
    is1MSupported: true,
  },
  /* 待后续预设模型完善后再行开放
  {
    id: 'ollama',
    name: 'Ollama (Local)',
    defaultBaseUrl: 'http://127.0.0.1:11434/v1',
    apiKeyEnvName: 'OLLAMA_API_KEY',
    baseUrlEnvName: 'OLLAMA_HOST',
    requiresApiKey: false,
  },
  {
    id: 'custom',
    name: 'Custom (OpenAI-compatible Proxy)',
    defaultBaseUrl: 'https://api.openai.com/v1',
    apiKeyEnvName: 'CUSTOM_API_KEY',
    baseUrlEnvName: 'CUSTOM_BASE_URL',
    requiresApiKey: true,
  },
  */
];

export const DEFAULT_PRESET_CONFIG: QingmeiConfig = {
  activeProvider: 'deepseek',
  activeModel: 'deepseek-flash',
  securityMode: 'interactive',
  providers: {
    deepseek: {
      apiKey: '',
      baseUrl: 'https://api.deepseek.com/v1',
      defaultModel: 'deepseek-flash',
      models: [
        {
          id: 'deepseek-flash',
          name: 'deepseek-flash',
          context: '1M',
          contextWindow: 1000000,
          is1MContext: true,
          supportsTools: true,
          supportsReasoning: true,
        },
        {
          id: 'deepseek-v4-pro',
          name: 'deepseek-v4-pro',
          context: '1M',
          contextWindow: 1000000,
          is1MContext: true,
          supportsTools: true,
          supportsReasoning: true,
        },
      ],
    },
    gemini: {
      apiKey: '',
      baseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai/',
      defaultModel: 'gemini-4-neon',
      models: [
        {
          id: 'gemini-4-neon',
          name: 'gemini-4-neon',
          context: '1M',
          contextWindow: 1000000,
          is1MContext: true,
          supportsTools: true,
          supportsReasoning: true,
        },
        {
          id: 'gemini-4-carbon',
          name: 'gemini-4-carbon',
          context: '1M',
          contextWindow: 1000000,
          is1MContext: true,
          supportsTools: true,
          supportsReasoning: true,
        },
        {
          id: 'gemini-4-hydrogen',
          name: 'gemini-4-hydrogen',
          context: '1M',
          contextWindow: 1000000,
          is1MContext: true,
          supportsTools: true,
          supportsReasoning: true,
        },
      ],
    },
    openai: {
      apiKey: '',
      baseUrl: 'https://api.openai.com/v1',
      defaultModel: 'gpt-6.3-astra',
      models: [
        {
          id: 'gpt-6.3-astra',
          name: 'gpt-6.3-astra',
          context: '1M',
          contextWindow: 1000000,
          is1MContext: true,
          supportsTools: true,
          supportsReasoning: true,
        },
        {
          id: 'gpt-6.2-astra',
          name: 'gpt-6.2-astra',
          context: '1M',
          contextWindow: 1000000,
          is1MContext: true,
          supportsTools: true,
          supportsReasoning: true,
        },
        {
          id: 'gpt-6.2-sol',
          name: 'gpt-6.2-sol',
          context: '1M',
          contextWindow: 1000000,
          is1MContext: true,
          supportsTools: true,
          supportsReasoning: true,
        },
      ],
    },
    grok: {
      apiKey: '',
      baseUrl: 'https://api.x.ai/v1',
      defaultModel: 'grok-4.7',
      models: [
        {
          id: 'grok-4.7',
          name: 'grok-4.7',
          context: '500k',
          contextWindow: 500000,
          is1MContext: false,
          supportsTools: true,
          supportsReasoning: true,
        },
        {
          id: 'grok-4.6',
          name: 'grok-4.6',
          context: '500k',
          contextWindow: 500000,
          is1MContext: false,
          supportsTools: true,
          supportsReasoning: true,
        },
        {
          id: 'grok-4.5',
          name: 'grok-4.5',
          context: '500k',
          contextWindow: 500000,
          is1MContext: false,
          supportsTools: true,
          supportsReasoning: true,
        },
        {
          id: 'grok-4.3',
          name: 'grok-4.3',
          context: '1M',
          contextWindow: 1000000,
          is1MContext: true,
          supportsTools: true,
          supportsReasoning: false,
        },
      ],
    },
    glm: {
      apiKey: '',
      baseUrl: 'https://open.bigmodel.cn/api/paas/v4/',
      defaultModel: 'GLM-5.4',
      models: [
        {
          id: 'GLM-5.4',
          name: 'GLM-5.4',
          context: '1M',
          contextWindow: 1000000,
          is1MContext: true,
          supportsTools: true,
          supportsReasoning: true,
        },
        {
          id: 'GLM-5.3-Flash',
          name: 'GLM-5.3-Flash',
          context: '1M',
          contextWindow: 1000000,
          is1MContext: true,
          supportsTools: true,
          supportsReasoning: true,
        },
        {
          id: 'GLM-5.3',
          name: 'GLM-5.3',
          context: '1M',
          contextWindow: 1000000,
          is1MContext: true,
          supportsTools: true,
          supportsReasoning: true,
        },
        {
          id: 'GLM-5',
          name: 'GLM-5',
          context: '1M',
          contextWindow: 1000000,
          is1MContext: true,
          supportsTools: true,
          supportsReasoning: true,
        },
      ],
    },
    qwen: {
      apiKey: '',
      baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1',
      defaultModel: 'qwen4-max',
      models: [
        {
          id: 'qwen4-max',
          name: 'qwen4-max',
          context: '1M',
          contextWindow: 1000000,
          is1MContext: true,
          supportsTools: true,
          supportsReasoning: true,
        },
        {
          id: 'qwen3.8-max',
          name: 'qwen3.8-max',
          context: '1M',
          contextWindow: 1000000,
          is1MContext: true,
          supportsTools: true,
          supportsReasoning: true,
        },
        {
          id: 'qwen3.8-flash',
          name: 'qwen3.8-flash',
          context: '1M',
          contextWindow: 1000000,
          is1MContext: true,
          supportsTools: true,
          supportsReasoning: true,
        },
        {
          id: 'qwen3.7-max',
          name: 'qwen3.7-max',
          context: '1M',
          contextWindow: 1000000,
          is1MContext: true,
          supportsTools: true,
          supportsReasoning: true,
        },
        {
          id: 'qwen3.7-plus',
          name: 'qwen3.7-plus',
          context: '1M',
          contextWindow: 1000000,
          is1MContext: true,
          supportsTools: true,
          supportsReasoning: false,
        },
        {
          id: 'qwen3.7-flash',
          name: 'qwen3.7-flash',
          context: '1M',
          contextWindow: 1000000,
          is1MContext: true,
          supportsTools: true,
          supportsReasoning: false,
        },
      ],
    },
    anthropic: {
      apiKey: '',
      baseUrl: 'https://api.anthropic.com/v1',
      defaultModel: 'claude-sonnet-5-5',
      models: [
        {
          id: 'claude-sonnet-5-5',
          name: 'claude-sonnet-5-5',
          context: '1M',
          contextWindow: 1000000,
          is1MContext: true,
          supportsTools: true,
          supportsReasoning: true,
        },
        {
          id: 'claude-opus-5-5',
          name: 'claude-opus-5-5',
          context: '1M',
          contextWindow: 1000000,
          is1MContext: true,
          supportsTools: true,
          supportsReasoning: true,
        },
        {
          id: 'claude-fable-5-2',
          name: 'claude-fable-5-2',
          context: '1M',
          contextWindow: 1000000,
          is1MContext: true,
          supportsTools: true,
          supportsReasoning: true,
        },
        {
          id: 'claude-haiku-5-5',
          name: 'claude-haiku-5-5',
          context: '1M',
          contextWindow: 1000000,
          is1MContext: true,
          supportsTools: true,
          supportsReasoning: true,
        },
      ],
    },
    moonshot: {
      apiKey: '',
      baseUrl: 'https://api.moonshot.cn/v1',
      defaultModel: 'kimi-k3.1-pro',
      models: [
        {
          id: 'kimi-k3.1-pro',
          name: 'kimi-k3.1-pro',
          context: '1M',
          contextWindow: 1000000,
          is1MContext: true,
          supportsTools: true,
          supportsReasoning: true,
        },
        {
          id: 'kimi-k3.1-pro-highspeed',
          name: 'kimi-k3.1-pro-highspeed',
          context: '1M',
          contextWindow: 1000000,
          is1MContext: true,
          supportsTools: true,
          supportsReasoning: true,
        },
        {
          id: 'kimi-k3',
          name: 'kimi-k3',
          context: '1M',
          contextWindow: 1000000,
          is1MContext: true,
          supportsTools: true,
          supportsReasoning: true,
        },
      ],
    },
    minimax: {
      apiKey: '',
      baseUrl: 'https://api.minimax.io/v1',
      defaultModel: 'MiniMax-M4',
      models: [
        {
          id: 'MiniMax-M4',
          name: 'MiniMax-M4',
          context: '1M',
          contextWindow: 1000000,
          is1MContext: true,
          supportsTools: true,
          supportsReasoning: true,
        },
        {
          id: 'MiniMax-M4-Highspeed',
          name: 'MiniMax-M4-Highspeed',
          context: '1M',
          contextWindow: 1000000,
          is1MContext: true,
          supportsTools: true,
          supportsReasoning: true,
        },
      ],
    },
    hunyuan: {
      apiKey: '',
      baseUrl: 'https://tokenhub.tencentmaas.com/v1',
      defaultModel: 'hy4',
      models: [
        {
          id: 'hy4',
          name: 'hy4',
          context: '1M',
          contextWindow: 1000000,
          is1MContext: true,
          supportsTools: true,
          supportsReasoning: true,
        },
        {
          id: 'hy4-flash',
          name: 'hy4-flash',
          context: '1M',
          contextWindow: 1000000,
          is1MContext: true,
          supportsTools: true,
          supportsReasoning: true,
        },
      ],
    },
    /* 待后续预设模型完善后再行开放
    ollama: {
      apiKey: '',
      baseUrl: 'http://127.0.0.1:11434/v1',
      defaultModel: '',
      models: [],
    },
    */
  },
  thinkingEffort: 'medium',
  compaction: {
    enabled: true,
    thresholdPercentage: 60,
    recentWindowMessages: 10,
    maxToolOutputChars: 1500,
  },
  trustedWorkspaces: [],
};





