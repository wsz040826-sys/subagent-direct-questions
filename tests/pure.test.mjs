import assert from 'node:assert/strict'
import test from 'node:test'

import { attributeRequest, isDelegated, retargetRequest, rootAgentOf } from '../lib/pure.js'

/** 造一个最小 agent：只有本插件读的 session.header 字段。 */
function agent(id, header = {}) {
  return { id, session: { header: { id, ...header } } }
}

/** 用 Map 模拟 ctx.agents.get(id)。 */
function registry(...agents) {
  const map = new Map(agents.map((item) => [item.id, item]))
  return (id) => map.get(id)
}

test('顶层 agent 的请求原样返回，不做改挂', () => {
  const root = agent('root', { origin: 'web' })
  const request = { questions: [{ id: 'q' }], agent: root }
  assert.equal(retargetRequest(registry(root), request), request)
})

test('子 agent 的请求改挂到顶层 agent，其余字段保持不变', () => {
  const root = agent('root', { origin: 'web' })
  const child = agent('child', { parentSession: 'root', origin: 'subagent' })
  const request = { questions: [{ id: 'q' }], agent: child, signal: 'sig' }
  const moved = retargetRequest(registry(root, child), request)
  assert.notEqual(moved, request)
  assert.equal(moved.agent, root)
  assert.equal(moved.signal, 'sig')
  assert.deepEqual(moved.questions, request.questions)
})

test('多级委托一路走到最顶层', () => {
  const root = agent('root', { origin: 'desktop' })
  const mid = agent('mid', { parentSession: 'root', origin: 'subagent' })
  const leaf = agent('leaf', { parentSession: 'mid', origin: 'subagent' })
  assert.equal(rootAgentOf(registry(root, mid, leaf), leaf), root)
  const moved = retargetRequest(registry(root, mid, leaf), { agent: leaf })
  assert.equal(moved.agent, root)
})

test('父会话不在线时保持原样，交回原生报错', () => {
  const child = agent('child', { parentSession: 'gone', origin: 'subagent' })
  const request = { agent: child }
  assert.equal(rootAgentOf(registry(child), child), undefined)
  assert.equal(retargetRequest(registry(child), request), request)
})

test('父链成环时不死循环，保持原样', () => {
  const a = agent('a', { parentSession: 'b', origin: 'subagent' })
  const b = agent('b', { parentSession: 'a', origin: 'subagent' })
  assert.equal(rootAgentOf(registry(a, b), a), undefined)
  assert.equal(retargetRequest(registry(a, b), { agent: a }).agent, a)
})

test('已带委托身份但没有父链的请求保持原样', () => {
  const orphan = agent('orphan', { origin: 'subagent' })
  const request = { agent: orphan }
  assert.equal(retargetRequest(registry(orphan), request), request)
})

test('无 agent 的 agentless 请求不参与改挂', () => {
  const request = { questions: [{ id: 'q' }] }
  assert.equal(retargetRequest(registry(), request), request)
})

test('链路顶端本身仍是委托身份时保持原样', () => {
  const weird = agent('weird', { origin: 'subagent' })
  const child = agent('child', { parentSession: 'weird', origin: 'subagent' })
  assert.equal(isDelegated(weird), true)
  assert.equal(retargetRequest(registry(weird, child), { agent: child }).agent, child)
})

test('题干加上来源标签，id 与选项保持不动', () => {
  const request = {
    questions: [
      { id: 'q1', question: '选哪个方案？', options: [{ label: 'A' }], multiSelect: false },
      { id: 'q2', question: '要保留旧文件吗？' },
    ],
  }
  const labelled = attributeRequest(request, '【子 agent「ask-test」提问】')
  assert.equal(labelled.questions[0].question, '【子 agent「ask-test」提问】选哪个方案？')
  assert.equal(labelled.questions[0].id, 'q1')
  assert.deepEqual(labelled.questions[0].options, [{ label: 'A' }])
  assert.equal(labelled.questions[0].multiSelect, false)
  assert.equal(labelled.questions[1].question, '【子 agent「ask-test」提问】要保留旧文件吗？')
})

test('标签为空或请求没有题目时原样返回', () => {
  const request = { questions: [{ id: 'q', question: 'x' }] }
  assert.equal(attributeRequest(request, ''), request)
  assert.equal(attributeRequest(request, undefined), request)
  assert.equal(attributeRequest({ questions: [] }, '【x】').questions.length, 0)
  assert.equal(attributeRequest({}, '【x】').questions, undefined)
})

test('题目缺 question 文本时只跳过该题', () => {
  const request = { questions: [{ id: 'a' }, { id: 'b', question: 'y' }] }
  const labelled = attributeRequest(request, '【x】')
  assert.equal(labelled.questions[0].question, undefined)
  assert.equal(labelled.questions[1].question, '【x】y')
})
