import assert from 'node:assert/strict'
import test from 'node:test'

import { apply } from '../index.js'

/** 造一个最小 agent：只有本插件读的 session.header 字段。 */
function agent(id, header = {}) {
  return { id, session: { header: { id, ...header } } }
}

/** 假 userQuestions 服务：记录每次真正被调用的请求。 */
function fakeQuestions() {
  const calls = []
  return {
    calls,
    ask(request) {
      calls.push({ method: 'ask', request })
      return { ok: 'ask', agent: request.agent }
    },
    askTimed(request, callId, timeoutMs) {
      calls.push({ method: 'askTimed', request, callId, timeoutMs })
      return { ok: 'timed', agent: request.agent }
    },
  }
}

/** 假 ctx：get() 取服务，effect() 收集清理器。 */
function fakeContext(services) {
  const disposers = []
  return {
    disposers,
    logger: { info() {}, warn() {} },
    get: (name) => services[name],
    effect: (factory) => {
      const disposer = factory()
      disposers.push(disposer)
      return disposer
    },
  }
}

function setup({ named = true } = {}) {
  const root = agent('root', { origin: 'web' })
  const child = agent('child', { parentSession: 'root', origin: 'subagent' })
  const questions = fakeQuestions()
  const agents = { get: (id) => ({ root, child })[id] }
  const subagents = named
    ? { namesOf: () => ({ self: 'ask-test', parent: 'lead' }) }
    : undefined
  const ctx = fakeContext({ userQuestions: questions, agents, subagents })
  return { root, child, questions, ctx }
}

test('子 agent 的 ask 改挂到顶层 agent', () => {
  const { root, child, questions, ctx } = setup()
  apply(ctx)
  const result = questions.ask({ questions: [], agent: child, signal: 'sig' })
  assert.equal(questions.calls.length, 1)
  assert.equal(questions.calls[0].request.agent, root)
  assert.equal(questions.calls[0].request.signal, 'sig')
  assert.equal(result.agent, root)
})

test('顶层 agent 的 ask 不受影响', () => {
  const { root, questions, ctx } = setup()
  apply(ctx)
  questions.ask({ questions: [], agent: root })
  assert.equal(questions.calls[0].request.agent, root)
})

test('askTimed 也改挂，callId/timeout 原样传递', () => {
  const { root, child, questions, ctx } = setup()
  apply(ctx)
  questions.askTimed({ questions: [], agent: child }, 'call-1', 120000)
  const call = questions.calls[0]
  assert.equal(call.method, 'askTimed')
  assert.equal(call.request.agent, root)
  assert.equal(call.callId, 'call-1')
  assert.equal(call.timeoutMs, 120000)
})

test('子 agent 的题干带上它的名字', () => {
  const { child, questions, ctx } = setup()
  apply(ctx)
  questions.ask({ questions: [{ id: 'q', question: '选哪个？' }], agent: child })
  assert.equal(questions.calls[0].request.questions[0].question, '【子 agent「ask-test」提问】选哪个？')
})

test('拿不到名字时退化为不带名字的标签', () => {
  const { child, questions, ctx } = setup({ named: false })
  apply(ctx)
  questions.ask({ questions: [{ id: 'q', question: '选哪个？' }], agent: child })
  assert.equal(questions.calls[0].request.questions[0].question, '【子 agent 提问】选哪个？')
})

test('顶层 agent 的题干不加标签', () => {
  const { root, questions, ctx } = setup()
  apply(ctx)
  questions.ask({ questions: [{ id: 'q', question: '选哪个？' }], agent: root })
  assert.equal(questions.calls[0].request.questions[0].question, '选哪个？')
})

test('enabled: false 时完全不动服务', () => {
  const { child, questions, ctx } = setup()
  const originalAsk = questions.ask
  apply(ctx, { enabled: false })
  assert.equal(questions.ask, originalAsk)
})

test('卸载时还原原方法', () => {
  const { questions, ctx } = setup()
  const originalAsk = questions.ask
  const originalAskTimed = questions.askTimed
  apply(ctx)
  assert.notEqual(questions.ask, originalAsk)
  for (const dispose of ctx.disposers) dispose()
  assert.equal(questions.ask, originalAsk)
  assert.equal(questions.askTimed, originalAskTimed)
})

test('重复 apply 不会叠加包裹', () => {
  const { child, questions, ctx } = setup()
  apply(ctx)
  const once = questions.ask
  apply(ctx)
  assert.equal(questions.ask, once)
  questions.ask({ questions: [], agent: child })
  assert.equal(questions.calls.length, 1)
})
