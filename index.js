/**
 * 子 agent 直接提问插件。
 *
 * 现状：子 agent 调 `ask_user_question` 会被 `@deepseek-ai/dsh-user-questions` 挡下，
 * 报 “human interaction is unavailable while the calling agent is owned by another live agent”。
 * 该判断写死在 `UserQuestionService.assertLiveRoot()` 里（`origin === 'subagent'` 即拒绝），
 * 服务本身 `Config` 为空，profile 也没有开关，所以没有配置可改。
 *
 * 本插件不注册新工具、不改 tool schema，只在服务实例上包一层 `ask()` / `askTimed()`：
 * 当调用方是子 agent 时，把请求改挂到 `parentSession` 链顶端的 live 顶层 agent 上，
 * 并给题干加一行来源标签。于是提问按顶层会话的 scope 走 Web answerer，用户在自己
 * 正在看的会话里就能作答；答案仍沿原路径返回给子 agent 的那次工具调用。
 *
 * 代价与边界见 README：这是对核心不变量的运行时拦截，不是官方支持路径。
 */
import { attributeRequest, retargetRequest } from './lib/pure.js'

export const name = 'subagent-direct-questions'

/** 缺任一核心服务就整体沉默：宁可退回原生报错，也不影响会话。 */
export const inject = ['userQuestions', 'agents']

/** 标记已打过补丁的实例，避免插件重载时重复包裹。 */
const PATCHED = Symbol.for('dsh.subagent-direct-questions.patched')

/** 取子 agent 的模型侧名字（如 `ask-test`，多级委托是 `a/b`）；取不到时返回 undefined。 */
function subagentName(ctx, agent) {
  try {
    const subagents = ctx.get ? ctx.get('subagents') : undefined
    const names = subagents?.namesOf?.(agent)
    const name = names?.self
    return typeof name === 'string' && name.length > 0 ? name : undefined
  } catch {
    return undefined
  }
}

export function apply(ctx, config) {
  const options = { enabled: true, ...(config && typeof config === 'object' ? config : {}) }
  if (options.enabled === false) return

  const questions = ctx.get ? ctx.get('userQuestions') : undefined
  const agents = ctx.get ? ctx.get('agents') : undefined
  if (!questions || !agents) return
  if (questions[PATCHED] === true) return
  if (typeof questions.ask !== 'function' || typeof questions.askTimed !== 'function') {
    ctx.logger?.warn?.('[subagent-direct-questions] userQuestions.ask/askTimed 不可用，跳过')
    return
  }

  const originalAsk = questions.ask
  const originalAskTimed = questions.askTimed
  const lookup = (id) => agents.get(id)

  /** 先改挂，再按需要给题干加来源标签。 */
  const rewrite = (request) => {
    const moved = retargetRequest(lookup, request)
    if (moved === request) return request
    const name = subagentName(ctx, request.agent)
    return attributeRequest(moved, name === undefined ? '【子 agent 提问】' : `【子 agent「${name}」提问】`)
  }

  const ask = function (request) {
    return originalAsk.call(questions, rewrite(request))
  }

  const askTimed = function (request, callId, timeoutMs) {
    // askTimed 内部会再调 this.ask；这里先改挂，等待表才会挂在顶层 agent 上，
    // 客户端 attachWait 用同一身份也能对上。
    return originalAskTimed.call(questions, rewrite(request), callId, timeoutMs)
  }

  try {
    questions.ask = ask
    questions.askTimed = askTimed
  } catch (error) {
    ctx.logger?.warn?.(`[subagent-direct-questions] userQuestions 实例不可写，补丁未生效：${String(error)}`)
    return
  }
  if (questions.ask !== ask || questions.askTimed !== askTimed) {
    ctx.logger?.warn?.('[subagent-direct-questions] userQuestions 实例未接受补丁，跳过')
    return
  }

  Object.defineProperty(questions, PATCHED, { value: true, configurable: true, enumerable: false })
  ctx.logger?.info?.('[subagent-direct-questions] active: delegated ask_user_question 改挂到顶层 agent')

  ctx.effect(() => () => {
    if (questions.ask === ask) questions.ask = originalAsk
    if (questions.askTimed === askTimed) questions.askTimed = originalAskTimed
    if (questions[PATCHED] === true) delete questions[PATCHED]
  })
}
