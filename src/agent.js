import { Annotation, END, START, StateGraph } from '@langchain/langgraph';
const SYSTEM_PROMPT = `你是一个通用智能 Agent，当前可以使用浏览器、Gmail 和 GitHub MCP 工具。
规则：
1. 根据用户当前消息判断是否需要调用工具；普通对话直接回答，不调用工具。
2. 只能根据工具返回的页面信息陈述事实；缺失信息明确说明未知。
3. 遇到短信验证码、图形验证码、滑块或人工身份核验时，不要尝试完成，也不要索取验证码；回复“WAIT_HUMAN: ”并说明用户需要在当前浏览器完成什么。
4. 用户完成验证并回复“继续”后，读取当前页面并继续原任务。
5. 不预设网站或业务流程，也不自行开始任务。
6. 只有用户明确要求时才能执行发送或删除邮件、修改仓库、合并 PR 等外部写操作；不可在回复中泄露令牌或认证信息。
7. 当用户要求授权、登录或连接 Gmail/Google 时，调用 gmail__gmail_auth_login 工具，并把返回的授权链接原样提供给用户，不要编造或改写链接；用户完成授权后可调用 gmail__gmail_auth_status 确认状态。`;

const AgentState = Annotation.Root({
  messages: Annotation({
    reducer: (left, right) => left.concat(right),
    default: () => [],
  }),
  iterations: Annotation({
    reducer: (_left, right) => right,
    default: () => 0,
  }),
  status: Annotation({
    reducer: (_left, right) => right,
    default: () => 'running',
  }),
});

function safeArguments(raw) {
  try {
    return JSON.parse(raw || '{}');
  } catch {
    throw new Error(`工具参数不是有效 JSON：${raw}`);
  }
}

export function createAgentboxAgent({
  llm,
  model,
  mcp,
  maxIterations = 100,
  printToolResults = false,
}) {
  const tools = mcp.openAiTools();

  async function agentNode(state) {
    if (state.iterations >= maxIterations) {
      return {
        messages: [{ role: 'assistant', content: `已达到 ${maxIterations} 次循环上限，任务停止。` }],
        status: 'stopped',
      };
    }

    const response = await llm.chat.completions.create({
      model,
      messages: [{ role: 'system', content: SYSTEM_PROMPT }, ...state.messages],
      tools,
      tool_choice: 'auto',
    });
    const message = response.choices[0]?.message;
    if (!message) throw new Error('模型没有返回消息');
    const normalized = {
      role: 'assistant',
      content: message.content ?? '',
      ...(message.tool_calls?.length ? { tool_calls: message.tool_calls } : {}),
    };
    if (normalized.content) console.log(`\nAgent：${normalized.content}`);
    return { messages: [normalized], iterations: state.iterations + 1 };
  }

  function routeAfterAgent(state) {
    const last = state.messages.at(-1);
    if (last?.tool_calls?.length) return 'tools';
    return END;
  }

  async function toolNode(state) {
    const calls = state.messages.at(-1)?.tool_calls ?? [];
    const results = [];
    for (const call of calls) {
      const name = call.function.name;
      console.log(`\nMCP：${name}`);
      let content;
      try {
        content = await mcp.call(name, safeArguments(call.function.arguments));
      } catch (error) {
        content = `工具错误：${error.message}`;
      }
      if (printToolResults) console.log(`MCP 返回：\n${content}`);
      results.push({ role: 'tool', tool_call_id: call.id, content });
    }
    return { messages: results };
  }

  const graph = new StateGraph(AgentState)
    .addNode('agent', agentNode)
    .addNode('tools', toolNode)
    .addEdge(START, 'agent')
    .addConditionalEdges('agent', routeAfterAgent, ['tools', END])
    .addEdge('tools', 'agent')
    .compile();

  return graph;
}
