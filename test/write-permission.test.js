import test from 'node:test'
import assert from 'node:assert/strict'
import { confirmHighRiskWrite, connectionPermissions, mutationApprovals, writePermissionDecision } from '../lib/write-permission.js'

const conn = { id: 'local', type: 'mysql', database: 'demo', readOnly: false, allowWrite: true }
const sql = "UPDATE items SET name='ok' WHERE id=1"
const plan = { table: 'items', operation: 'UPDATE', destructive: false }
const full = { sandbox: 'danger-full-access', approval: 'never' }
const workspace = { sandbox: 'workspace-write', approval: 'ask' }

test('existing data permissions do not grant DDL or destructive operations', () => {
  assert.deepEqual(connectionPermissions(conn), { allowWrite: true, allowDDL: false, allowDestructive: false })
  for (const override of [{ readOnly: true }, { enabled: false }]) {
    const flags = connectionPermissions({ ...conn, allowDDL: true, allowDestructive: true, ...override })
    assert.deepEqual(flags, { allowWrite: false, allowDDL: false, allowDestructive: false })
  }
})

test('full access only auto-allows ordinary writes and asks on destructive DML and DDL', () => {
  const enabled = { ...conn, allowDDL: true, allowDestructive: true }
  assert.equal(writePermissionDecision(full.sandbox, full, enabled, sql, plan).kind, 'allow')
  assert.equal(writePermissionDecision(workspace.sandbox, workspace, enabled, sql, plan).kind, 'ask')
  for (const operation of ['DELETE FROM', 'DROP TABLE']) {
    const statement = `${operation} items`
    const result = writePermissionDecision(full.sandbox, full, enabled, statement, { ...plan, operation, destructive: true })
    assert.equal(result.kind, 'ask')
    assert.ok(result.reason.includes(statement))
    assert.match(result.reason, /高风险/)
  }
})

test('full access requires an explicit one-time approval for the current call', async () => {
  const controller = new AbortController()
  const exec = { callId: 'call-1', agent: {}, signal: controller.signal }
  const reason = '高风险操作\nDROP TABLE items'
  const reply = async (answers) => confirmHighRiskWrite({
    async ask(request) {
      assert.equal(request.agent, exec.agent)
      assert.equal(request.signal, exec.signal)
      const [question] = request.questions
      assert.equal(question.intent.kind, 'approval')
      assert.equal(question.intent.always, undefined)
      assert.ok(question.detail.includes('DROP TABLE items'))
      return { answers }
    },
  }, exec, reason)
  const granted = { id: 'dbq-call-1', selected: ['仅本次允许'] }
  assert.equal((await reply([granted])).kind, 'allow')
  for (const answers of [[], [{ ...granted, selected: [] }], [{ ...granted, selected: ['拒绝'] }],
    [{ ...granted, id: 'other' }], [{ ...granted, custom: 'other' }], [granted, granted]]) {
    assert.equal((await reply(answers)).kind, 'deny')
  }
  assert.equal((await confirmHighRiskWrite(undefined, exec, reason)).kind, 'deny')
  controller.abort()
  assert.equal((await reply([granted])).kind, 'cancel')
})

test('ask presets show connection, target, risk and the entire statement', () => {
  const longSQL = 'ALTER TABLE items ' + ' '.repeat(1200) + 'DROP COLUMN name'
  for (const spec of [workspace, { ...full, approval: 'ask' }]) {
    const result = writePermissionDecision('ask-preset', spec, conn, longSQL, { ...plan, destructive: true, operation: '删除字段' })
    assert.equal(result.kind, 'ask')
    for (const text of ['local', 'demo', 'items', '高风险', '删除字段', longSQL]) assert.ok(result.reason.includes(text))
  }
})

test('read-only, unknown or non-interactive workspace presets fail closed', () => {
  for (const [preset, spec] of [['read-only', { sandbox: 'read-only', approval: 'ask' }], ['custom', null], ['workspace-write', { ...workspace, approval: 'never' }]]) {
    assert.equal(writePermissionDecision(preset, spec, conn, sql, plan).kind, 'deny')
    assert.equal(writePermissionDecision(preset, spec, conn, sql, { ...plan, destructive: true }).kind, 'deny')
  }
})

test('approval is bound to one execution and an unchanged request', () => {
  const approvals = mutationApprovals()
  const exec = {}
  approvals.prepare(exec, 'original', plan)
  assert.throws(() => approvals.consume({}, 'original'))
  assert.throws(() => approvals.consume(exec, 'changed'))
  assert.throws(() => approvals.consume(exec, 'original'))
  approvals.prepare(exec, 'original', { ...plan, destructive: true })
  assert.equal(approvals.consume(exec, 'original'), true)
  assert.throws(() => approvals.consume(exec, 'original'))
})
