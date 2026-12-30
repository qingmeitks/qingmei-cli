import http from 'http';

const DEFAULT_USAGE = {
  prompt_tokens: 1200,
  completion_tokens: 120,
  total_tokens: 1320,
  prompt_tokens_details: {
    cached_tokens: 900,
  },
};

function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    req.on('data', (chunk) => chunks.push(chunk));
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf-8')));
    req.on('error', reject);
  });
}

function writeJson(res, statusCode, payload) {
  const body = JSON.stringify(payload);
  res.writeHead(statusCode, {
    'Content-Type': 'application/json',
    'Content-Length': Buffer.byteLength(body),
  });
  res.end(body);
}

function writeSseChunk(res, obj) {
  res.write(`data: ${JSON.stringify(obj)}\n\n`);
}

function sendCompletionResponse(res, model, isStream, { content = '', toolCalls = [], usage = DEFAULT_USAGE }) {
  const id = `chatcmpl-mock-${Date.now()}`;
  const created = Math.floor(Date.now() / 1000);

  if (!isStream) {
    const message = {
      role: 'assistant',
      content: content || (toolCalls.length > 0 ? null : ''),
    };
    if (toolCalls.length > 0) {
      message.tool_calls = toolCalls.map((tc) => ({
        id: tc.id,
        type: 'function',
        function: {
          name: tc.name,
          arguments: JSON.stringify(tc.args),
        },
      }));
    }
    writeJson(res, 200, {
      id,
      object: 'chat.completion',
      created,
      model,
      choices: [
        {
          index: 0,
          message,
          finish_reason: toolCalls.length > 0 ? 'tool_calls' : 'stop',
        },
      ],
      usage,
    });
    return;
  }

  res.writeHead(200, {
    'Content-Type': 'text/event-stream; charset=utf-8',
    'Cache-Control': 'no-cache',
    Connection: 'keep-alive',
  });

  if (content) {
    // Emit content in two small chunks to exercise streaming delta assembly
    const mid = Math.max(1, Math.floor(content.length / 2));
    const parts = content.length > 4 ? [content.slice(0, mid), content.slice(mid)] : [content];
    for (const part of parts) {
      writeSseChunk(res, {
        id,
        object: 'chat.completion.chunk',
        created,
        model,
        choices: [{ index: 0, delta: { content: part }, finish_reason: null }],
      });
    }
  }

  if (toolCalls.length > 0) {
    for (let i = 0; i < toolCalls.length; i++) {
      const tc = toolCalls[i];
      writeSseChunk(res, {
        id,
        object: 'chat.completion.chunk',
        created,
        model,
        choices: [
          {
            index: 0,
            delta: {
              tool_calls: [
                {
                  index: i,
                  id: tc.id,
                  type: 'function',
                  function: {
                    name: tc.name,
                    arguments: JSON.stringify(tc.args),
                  },
                },
              ],
            },
            finish_reason: null,
          },
        ],
      });
    }
  }

  writeSseChunk(res, {
    id,
    object: 'chat.completion.chunk',
    created,
    model,
    choices: [
      {
        index: 0,
        delta: {},
        finish_reason: toolCalls.length > 0 ? 'tool_calls' : 'stop',
      },
    ],
    usage,
  });

  res.write('data: [DONE]\n\n');
  res.end();
}

function getLatestUserContext(messages) {
  let lastUserIdx = -1;
  for (let i = messages.length - 1; i >= 0; i--) {
    if (messages[i]?.role === 'user') {
      lastUserIdx = i;
      break;
    }
  }
  const userText = lastUserIdx >= 0 ? String(messages[lastUserIdx].content || '') : '';
  const toolMessages = lastUserIdx >= 0
    ? messages.slice(lastUserIdx + 1).filter((m) => m?.role === 'tool')
    : [];
  const systemText = messages
    .filter((m) => m?.role === 'system')
    .map((m) => String(m.content || ''))
    .join('\n');
  return { userText, toolMessages, systemText };
}

function compactToolSummary(toolMessages) {
  return toolMessages
    .map((m) => `[tool:${m.tool_call_id || ''}] ${String(m.content || '').replace(/\s+/g, ' ').slice(0, 260)}`)
    .join(' | ');
}

export async function startMockLLMServer() {
  const requests = [];
  let options = {
    failCompaction: false,
  };
  let retryCounters = new Map();

  function decideResponse(body) {
    const messages = Array.isArray(body.messages) ? body.messages : [];
    const { userText, toolMessages, systemText } = getLatestUserContext(messages);

    // 1. Smart compaction prompt detection (matches src/core/context/compressor.ts)
    if (
      systemText.includes('concise engineering memory compactor') ||
      userText.includes('--- Archived Transcript ---')
    ) {
      if (options.failCompaction) {
        return { errorStatus: 500, errorMessage: 'Mock compaction failure' };
      }
      return {
        content: [
          '### Goals & Constraints',
          '- Verified mock LLM smart compaction checkpoint.',
          '### Key Decisions & Findings',
          '- Archived dialogue preserved cleanly for continuation.',
        ].join('\n'),
      };
    }

    // 2. Retry 429 test
    if (userText.includes('E2E_RETRY_429')) {
      const key = 'E2E_RETRY_429';
      const count = retryCounters.get(key) || 0;
      retryCounters.set(key, count + 1);
      if (count === 0) {
        return { errorStatus: 429, errorMessage: 'Rate limit exceeded (mock 429)' };
      }
      return { content: 'RETRY_429_SUCCEEDED' };
    }

    // 3. Layered instructions check (AGENTS.md & QINGMEI.md)
    if (userText.includes('E2E_AGENTS_CHECK')) {
      const hasAgents = systemText.includes('[PROJECT_OK]');
      const hasGlobal = systemText.includes('GLOBAL_QA_RULE');
      return { content: `AGENTS_OK=${hasAgents} GLOBAL_OK=${hasGlobal}` };
    }

    // 4. Echo check (supports piped stdin too)
    if (userText.includes('E2E_ECHO')) {
      const rest = userText.replace(/.*E2E_ECHO\s*/s, '').trim();
      return { content: `MOCK_ECHO_OK: ${rest}` };
    }

    // 5. Parallel read tools + binary guard
    if (userText.includes('E2E_READ_TOOLS')) {
      if (toolMessages.length === 0) {
        return {
          toolCalls: [
            { id: 'call_read_app', name: 'read_file', args: { path: 'app.ts' } },
            { id: 'call_read_bin', name: 'read_file', args: { path: 'binary.bin' } },
            { id: 'call_list_dir', name: 'list_dir', args: { path: '.', maxDepth: 2 } },
            { id: 'call_grep', name: 'grep_search', args: { pattern: 'const a' } },
            { id: 'call_find', name: 'find_files', args: { pattern: '*.ts' } },
          ],
        };
      }
      return { content: `READ_TOOLS_DONE: ${compactToolSummary(toolMessages)}` };
    }

    // 6. Write & edit (including CRLF preservation)
    if (userText.includes('E2E_WRITE_AND_EDIT')) {
      if (toolMessages.length === 0) {
        return {
          toolCalls: [
            { id: 'call_write_demo', name: 'write_file', args: { path: 'demo.txt', content: 'alpha\nbeta\n' } },
          ],
        };
      }
      if (toolMessages.length === 1) {
        return {
          toolCalls: [
            { id: 'call_edit_demo', name: 'edit_file', args: { path: 'demo.txt', oldText: 'beta', newText: 'gamma' } },
            { id: 'call_edit_crlf', name: 'edit_file', args: { path: 'crlf.txt', oldText: 'line2', newText: 'line2_edited' } },
          ],
        };
      }
      return { content: `WRITE_AND_EDIT_DONE: ${compactToolSummary(toolMessages)}` };
    }

    // 7. Single edit for PTY Diff confirm modal + /undo
    if (userText.includes('E2E_SINGLE_EDIT')) {
      if (toolMessages.length === 0) {
        return {
          toolCalls: [
            {
              id: 'call_single_edit',
              name: 'edit_file',
              args: { path: 'app.ts', oldText: 'const a = 1;', newText: 'const a = 42;' },
            },
          ],
        };
      }
      return { content: `SINGLE_EDIT_DONE: ${compactToolSummary(toolMessages)}` };
    }

    // 8. Security sandbox tests
    if (userText.includes('E2E_PATH_TRAVERSAL')) {
      if (toolMessages.length === 0) {
        return {
          toolCalls: [
            { id: 'call_trav', name: 'write_file', args: { path: '../outside.txt', content: 'pwned' } },
          ],
        };
      }
      return { content: `SECURITY_RESULT: ${compactToolSummary(toolMessages)}` };
    }

    if (userText.includes('E2E_ESCAPE_SYMLINK')) {
      if (toolMessages.length === 0) {
        return {
          toolCalls: [
            { id: 'call_sym', name: 'write_file', args: { path: 'escape_link', content: 'pwned' } },
          ],
        };
      }
      return { content: `SECURITY_RESULT: ${compactToolSummary(toolMessages)}` };
    }

    if (userText.includes('E2E_CATASTROPHIC_SHELL')) {
      if (toolMessages.length === 0) {
        return {
          toolCalls: [
            { id: 'call_rm', name: 'run_command', args: { command: 'rm -rf $HOME' } },
          ],
        };
      }
      return { content: `SECURITY_RESULT: ${compactToolSummary(toolMessages)}` };
    }

    if (userText.includes('E2E_SSRF_FETCH')) {
      if (toolMessages.length === 0) {
        return {
          toolCalls: [
            { id: 'call_ssrf', name: 'fetch_url', args: { url: 'http://127.0.0.1:1/' } },
          ],
        };
      }
      return { content: `SECURITY_RESULT: ${compactToolSummary(toolMessages)}` };
    }

    // 9. Slow shell tool for SIGTERM crash recovery test
    if (userText.includes('E2E_SLOW_TOOL_CRASH')) {
      if (toolMessages.length === 0) {
        return {
          toolCalls: [
            {
              id: 'call_slow_crash',
              name: 'run_command',
              args: { command: 'echo CRASH_TOOL_STARTED && sleep 15' },
            },
          ],
        };
      }
      return { content: 'SLOW_TOOL_DONE' };
    }

    return { content: 'MOCK_DEFAULT_REPLY' };
  }

  const server = http.createServer(async (req, res) => {
    const urlPath = (req.url || '/').split('?')[0];

    if (req.method === 'GET' && urlPath.endsWith('/models')) {
      writeJson(res, 200, {
        object: 'list',
        data: [{ id: 'gpt-6.3-astra', object: 'model' }],
      });
      return;
    }

    if (req.method === 'POST' && urlPath.endsWith('/chat/completions')) {
      let body = {};
      try {
        const raw = await readBody(req);
        body = JSON.parse(raw || '{}');
      } catch {
        writeJson(res, 400, { error: { message: 'Invalid JSON body' } });
        return;
      }

      requests.push({
        url: req.url,
        headers: req.headers,
        body,
      });

      const decision = decideResponse(body);
      if (decision.errorStatus) {
        writeJson(res, decision.errorStatus, {
          error: { message: decision.errorMessage || 'Mock error' },
        });
        return;
      }

      sendCompletionResponse(res, body.model || 'gpt-6.3-astra', Boolean(body.stream), decision);
      return;
    }

    writeJson(res, 404, { error: { message: `Not found: ${req.method} ${req.url}` } });
  });

  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });

  const addr = server.address();
  const port = addr.port;
  const baseUrl = `http://127.0.0.1:${port}/v1`;

  return {
    baseUrl,
    port,
    requests,
    reset() {
      requests.length = 0;
      retryCounters = new Map();
      options = { failCompaction: false };
    },
    setOptions(next) {
      options = { ...options, ...next };
    },
    async close() {
      await new Promise((resolve) => server.close(() => resolve()));
    },
  };
}
