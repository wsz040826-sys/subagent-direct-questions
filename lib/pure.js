/**
 * 纯逻辑：判断一个提问请求是否来自被委托的子 agent、找出它所属的顶层 agent，
 * 并给题干加上来源标签。
 *
 * 背景：`@deepseek-ai/dsh-user-questions` 的 `assertLiveRoot()` 在 `ask()` / `askTimed()`
 * 入口就拒绝 `session.header.origin === 'subagent'` 的调用方（错误码 DELEGATED_CALLER）。
 * 子 agent 的 origin 由 `@deepseek-ai/dsh-subagent` 在创建子会话时写死，且子会话头里带有
 * `parentSession`，因此可以沿这条链一路走到用户真正在看的那个顶层会话。
 *
 * 这里不碰 Cordis、不碰服务实例，只做“该挂到谁身上 / 题干该加什么前缀”的判断，方便单测。
 */

/** 子 agent 会话头里标记委托来源的值。 */
export const DELEGATED_ORIGIN = 'subagent'

/** 取会话头；agent 或 header 缺失时返回 undefined。 */
function headerOf(agent) {
  return agent?.session?.header
}

/** 该 agent 是否是委托出来的子 agent。 */
export function isDelegated(agent) {
  return headerOf(agent)?.origin === DELEGATED_ORIGIN
}

/**
 * 沿 `parentSession` 链走到最顶层、且仍能查到的 agent。
 *
 * @param {(id: string) => unknown} getAgent - 按 SessionId 查 live agent 的函数。
 * @param {unknown} agent - 起点 agent。
 * @returns 顶层 agent；链上任何一环查不到（父会话已不在线）或出现环时返回 undefined。
 */
export function rootAgentOf(getAgent, agent) {
  let current = agent
  const seen = new Set()
  for (;;) {
    const parentId = headerOf(current)?.parentSession
    if (parentId === undefined || parentId === null) return current
    const key = String(parentId)
    if (seen.has(key)) return undefined
    seen.add(key)
    const parent = getAgent(parentId)
    if (parent === undefined || parent === null) return undefined
    current = parent
  }
}

/**
 * 把带委托身份的提问请求改挂到顶层 agent；不适用时原样返回同一个对象。
 *
 * 改挂后 `ask()` 的 `assertLiveRoot()` 看到的是 live 的顶层 agent（origin 不是 subagent），
 * 问题因此按顶层会话的 scope 走 Web answerer，用户在自己正看着的会话里作答。
 *
 * @param {(id: string) => unknown} getAgent - 按 SessionId 查 live agent 的函数。
 * @param {object} request - 交给 `ctx.userQuestions.ask()` 的请求。
 * @returns 原请求，或仅替换了 `agent` 的新请求。
 */
export function retargetRequest(getAgent, request) {
  const agent = request?.agent
  if (agent === undefined || agent === null || !isDelegated(agent)) return request
  const root = rootAgentOf(getAgent, agent)
  if (root === undefined || root === null || root === agent || isDelegated(root)) return request
  return { ...request, agent: root }
}

/**
 * 给每道题的题干加上来源标签（例如 `【子 agent「ask-test」提问】`）。
 *
 * 只改题干文本，不动 `id`、`options`、`multiSelect`：答案仍按 id 配对，
 * 子 agent 收到的工具结果不受影响。
 *
 * @param {object} request - 提问请求。
 * @param {string} label - 前缀标签；空串或非字符串时原样返回。
 * @returns 原请求，或题干已加前缀的新请求。
 */
export function attributeRequest(request, label) {
  if (typeof label !== 'string' || label.length === 0) return request
  const questions = request?.questions
  if (!Array.isArray(questions) || questions.length === 0) return request
  return {
    ...request,
    questions: questions.map((question) => (
      typeof question?.question === 'string'
        ? { ...question, question: `${label}${question.question}` }
        : question
    )),
  }
}
