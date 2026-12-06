export function resolveLlmConfig(env = process.env) {
  const provider = (env.LLM_PROVIDER || 'deepseek').trim().toLowerCase();
  if (provider === 'deepseek') {
    if (!env.DEEPSEEK_API_KEY) {
      throw new Error('缺少 DEEPSEEK_API_KEY；请在 .env 中填写，或将 LLM_PROVIDER 改为 openai');
    }
    return {
      provider,
      label: 'DeepSeek',
      apiKey: env.DEEPSEEK_API_KEY,
      baseURL: env.DEEPSEEK_BASE_URL || 'https://api.deepseek.com',
      model: env.DEEPSEEK_MODEL || 'deepseek-chat',
    };
  }
  if (provider === 'openai') {
    if (!env.OPENAI_API_KEY) {
      throw new Error('缺少 OPENAI_API_KEY；请在 .env 中填写');
    }
    return {
      provider,
      label: 'OpenAI',
      apiKey: env.OPENAI_API_KEY,
      baseURL: env.OPENAI_BASE_URL || 'https://api.openai.com/v1',
      model: env.OPENAI_MODEL || 'gpt-5-mini',
    };
  }
  throw new Error(`不支持的 LLM_PROVIDER：${provider}；可选 deepseek 或 openai`);
}

