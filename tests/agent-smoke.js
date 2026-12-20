import assert from 'node:assert/strict';
import { createAgentboxAgent } from '../src/agent.js';
import { resolveLlmConfig } from '../src/llm-config.js';
import { redirectArtifactArgs, toolAllowed } from '../src/mcp-client.js';

assert.equal(resolveLlmConfig({ LLM_PROVIDER: 'deepseek', DEEPSEEK_API_KEY: 'test' }).model, 'deepseek-chat');
assert.equal(resolveLlmConfig({ LLM_PROVIDER: 'openai', OPENAI_API_KEY: 'test' }).model, 'gpt-5-mini');
assert.equal(
  redirectArtifactArgs('browser_take_screenshot', { filename: '../shot.png' }).filename.replaceAll('\\', '/'),
  '.tmp/browser-artifacts/shot.png',
);
assert.equal(
  redirectArtifactArgs('browser_snapshot', { filename: 'C:\\temp\\filter-snap.yml' }).filename.replaceAll('\\', '/'),
  '.tmp/browser-artifacts/filter-snap.yml',
);
assert.equal(toolAllowed({ allow: ['*'], deny: [] }, 'send_email'), true);
assert.equal(toolAllowed({ allow: ['*'], deny: ['delete_*'] }, 'delete_email'), false);
assert.equal(toolAllowed({ allow: ['get_*'], deny: [] }, 'send_email'), false);

let modelCalls = 0;
let toolCalls = 0;
const llm = {
  chat: {
    completions: {
      async create() {
        modelCalls += 1;
        if (modelCalls === 1) {
          return {
            choices: [{ message: {
              role: 'assistant',
              content: null,
              tool_calls: [{
                id: 'call_1',
                type: 'function',
                function: { name: 'browser_snapshot', arguments: '{}' },
              }],
            } }],
          };
        }
        return { choices: [{ message: { role: 'assistant', content: '页面读取完成。' } }] };
      },
    },
  },
};
const mcp = {
  openAiTools() {
    return [{
      type: 'function',
      function: {
        name: 'browser_snapshot',
        description: '读取页面',
        parameters: { type: 'object', properties: {} },
      },
    }];
  },
  async call(name) {
    assert.equal(name, 'browser_snapshot');
    toolCalls += 1;
    return 'Agent开发工程师';
  },
};

const graph = createAgentboxAgent({ llm, model: 'test-model', mcp, maxIterations: 4 });
const originalLog = console.log;
const defaultLogs = [];
console.log = (...values) => defaultLogs.push(values.join(' '));
let result;
try {
  result = await graph.invoke({
    messages: [{ role: 'user', content: '读取当前页面' }],
    iterations: 0,
    status: 'running',
  });
} finally {
  console.log = originalLog;
}
assert.equal(modelCalls, 2);
assert.equal(toolCalls, 1);
assert.equal(result.messages.at(-1).content, '页面读取完成。');
assert.equal(defaultLogs.some(line => line.includes('MCP 返回：')), false);

modelCalls = 0;
const verboseLogs = [];
console.log = (...values) => verboseLogs.push(values.join(' '));
try {
  const verboseGraph = createAgentboxAgent({
    llm,
    model: 'test-model',
    mcp,
    maxIterations: 4,
    printToolResults: true,
  });
  await verboseGraph.invoke({
    messages: [{ role: 'user', content: '再次读取当前页面' }],
    iterations: 0,
    status: 'running',
  });
} finally {
  console.log = originalLog;
}
assert.equal(verboseLogs.some(line => line.includes('MCP 返回：\nAgent开发工程师')), true);
console.log('Agent 循环冒烟测试通过：模型 → MCP → 模型 → 完成。');
