import 'dotenv/config';
import OpenAI from 'openai';
import { createAgentboxAgent } from './agent.js';
import { resolveLlmConfig } from './llm-config.js';
import { AgentboxMcpClient } from './mcp-client.js';

const goal = process.argv.slice(2).join(' ').trim();
const printToolResults = process.env.AGENTBOX_PRINT_TOOL_RESULTS === '1';
if (!goal) {
  console.error('未提供 Agent 目标。纯对话请运行 npm run chat；调用 Agent 时使用 npm run agent -- "你的目标"。');
  process.exit(1);
}

let llmConfig;
try {
  llmConfig = resolveLlmConfig();
} catch (error) {
  console.error(`${error.message}。请参考 .env.example。`);
  process.exit(1);
}

const llm = new OpenAI({
  apiKey: llmConfig.apiKey,
  baseURL: llmConfig.baseURL,
});
const mcp = new AgentboxMcpClient();

try {
  console.log('正在连接 MCP…');
  await mcp.connect();
  console.log(`MCP：${JSON.stringify(mcp.status())}`);
  console.log(`模型：${llmConfig.label} / ${llmConfig.model}`);
  console.log(`目标：${goal}`);
  const graph = createAgentboxAgent({ llm, model: llmConfig.model, mcp, printToolResults });
  const result = await graph.invoke({
    messages: [{ role: 'user', content: goal }],
    iterations: 0,
    status: 'running',
  }, { recursionLimit: 100 });
  const final = [...result.messages].reverse().find(message => message.role === 'assistant' && message.content);
  if (final) console.log(`\n最终结果：\n${final.content}`);
} catch (error) {
  console.error(`运行失败：${error.message}`);
  process.exitCode = 1;
} finally {
  await mcp.close();
}
