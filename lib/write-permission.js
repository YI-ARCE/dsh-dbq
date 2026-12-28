// A connection can grant DML and DDL independently. Neither grants destructive operations.
export function connectionPermissions(conn) {
  const writable = conn.enabled !== false && conn.readOnly === false
  const allowWrite = writable && conn.allowWrite === true
  const allowDDL = writable && conn.allowDDL === true
  return { allowWrite, allowDDL, allowDestructive: (allowWrite || allowDDL) && conn.allowDestructive === true }
}

export function writePermissionDecision(preset, spec, conn, sql, plan) {
  if (!spec || preset === 'custom') {
    return { kind: 'deny', reason: '当前会话权限组合未匹配预设，数据库写入已拒绝' }
  }
  if (spec.sandbox === 'read-only') {
    return { kind: 'deny', reason: '当前会话为只读权限，禁止数据库写入' }
  }
  const fullAccess = preset === 'danger-full-access' && spec.sandbox === 'danger-full-access' && spec.approval === 'never'
  if (fullAccess && !plan.destructive) return { kind: 'allow' }
  if (!fullAccess && spec.approval !== 'ask') {
    return { kind: 'deny', reason: '当前会话禁止审批且不属于完全权限，数据库写入已拒绝' }
  }
  const reason = [
    plan.destructive ? '⚠ 高风险数据库操作，可能造成不可恢复的数据损失' : '数据库变更审批',
    `连接 ${conn.label || conn.id} (${conn.id})  ·  ${conn.type}  ${conn.host || ''}${conn.port ? ':' + conn.port : ''}`,
    `数据库 ${conn.database || '未指定'}  ·  目标 ${plan.table}`,
    `操作 ${plan.operation}`,
    plan.warning,
    `SQL\n${sql}`,
  ].filter(Boolean).join('\n')
  return { kind: 'ask', reason }
}

// DSH rejects tool-level asks under `never`. Use its blocking approval question
// for DBQ's own confirmation without changing the session policy.
export async function confirmHighRiskWrite(questions, exec, reason) {
  if (!questions) return { kind: 'deny', reason: '无法发起高风险数据库审批，未执行 SQL' }
  const id = `dbq-${exec.callId}`
  const approve = '仅本次允许'
  const reject = '拒绝'
  const { answers } = await questions.ask({
    agent: exec.agent,
    signal: exec.signal,
    questions: [{
      id,
      question: '是否允许本次高风险数据库操作？',
      detail: reason.replace(/^/gm, '    '),
      options: [{ label: reject }, { label: approve }],
      intent: { kind: 'approval', approve, reject },
    }],
  })
  if (exec.signal.aborted) return { kind: 'cancel' }
  const [answer] = answers
  if (answers.length === 1 && answer.id === id && !answer.custom &&
      answer.selected.length === 1 && answer.selected[0] === approve) {
    return { kind: 'allow' }
  }
  return { kind: 'deny', reason: '本次高风险数据库操作未获批准，未执行 SQL' }
}

// DSH passes the same execution object to pre-execute and the tool body.
// A rejected/cancelled execution is collected without retaining its SQL.
export function mutationApprovals() {
  const pending = new WeakMap()
  return {
    prepare(exec, signature, plan) {
      pending.set(exec, { signature, destructive: plan.destructive })
    },
    consume(exec, signature) {
      const entry = pending.get(exec)
      pending.delete(exec)
      if (!entry || entry.signature !== signature) {
        throw new Error('缺少本次授权或审批后权限、连接配置、工具或 SQL 已变化，请重新提交')
      }
      return entry.destructive
    },
  }
}
