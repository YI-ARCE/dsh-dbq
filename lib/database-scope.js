/** MySQL database is an access boundary, not just a default database. */
function denied(message) {
  throw new Error('数据库范围限制：' + message)
}

// Deliberately fail closed on dialect-dependent quoting and executable comments.
// Strings are opaque; quoted identifiers retain their case and punctuation.
function tokenize(sql) {
  const tokens = []
  for (let i = 0; i < sql.length;) {
    const ch = sql[i]
    if (/\s/.test(ch)) { i++; continue }
    if (sql.startsWith('/*', i) || sql.startsWith('--', i) || ch === '#') {
      denied('MySQL SQL 不支持注释，请移除注释后重试')
    }
    if (ch === '"') denied('MySQL SQL 请用反引号引用标识符、单引号引用字符串')
    if (ch === "'" || ch === '`') {
      const quote = ch
      let value = ''
      let closed = false
      for (i++; i < sql.length; i++) {
        if (sql[i] === '\\') denied('MySQL SQL 不支持反斜杠转义，请使用重复引号转义')
        if (sql[i] === quote) {
          if (sql[i + 1] === quote) { value += quote; i++; continue }
          i++; closed = true; break
        }
        value += sql[i]
      }
      if (!closed) denied('SQL 引号未闭合')
      tokens.push({ value, ident: quote === '`', quoted: true })
      continue
    }
    const identifier = /^[\p{L}_$][\p{L}\p{N}_$]*/u.exec(sql.slice(i))
    if (identifier) {
      tokens.push({ value: identifier[0], ident: true, quoted: false })
      i += identifier[0].length
      continue
    }
    const number = /^\d+(?:\.\d+)?(?:[eE][+-]?\d+)?/.exec(sql.slice(i))
    if (number) { tokens.push({ value: number[0], ident: false }); i += number[0].length; continue }
    tokens.push({ value: ch, ident: false })
    i++
  }
  if (tokens.at(-1)?.value === ';' && !tokens.at(-1).quoted) tokens.pop()
  if (tokens.some((t) => t.value === ';' && !t.quoted)) denied('不允许多条 SQL')
  return tokens
}

const keyword = (t) => t?.ident && !t.quoted ? t.value.toUpperCase() : ''

function identifierChain(tokens, start) {
  if (!tokens[start]?.ident) return null
  const parts = [tokens[start].value]
  let end = start + 1
  while (tokens[end]?.value === '.' && !tokens[end].quoted) {
    if (!tokens[end + 1]?.ident && tokens[end + 1]?.value !== '*') denied('无法解析限定名称')
    parts.push(tokens[end + 1].value)
    end += 2
  }
  return { parts, end }
}

function checkDatabase(database, requested) {
  // Exact match is intentional: database names may be case-sensitive on MySQL.
  if (requested !== database) denied(`连接仅允许数据库 "${database}"，不能访问 "${requested}"`)
}

function checkRelation(database, chain) {
  if (chain.parts.length > 2) denied('表名仅允许 表 或 当前数据库.表')
  if (chain.parts.length === 2) checkDatabase(database, chain.parts[0])
}

function validateShow(tokens, database) {
  let i = 1
  if (keyword(tokens[i]) === 'FULL') i++
  const kind = keyword(tokens[i++])
  if (kind === 'CREATE') {
    if (keyword(tokens[i++]) !== 'TABLE') denied('仅允许 SHOW CREATE TABLE')
    const chain = identifierChain(tokens, i)
    if (!chain || chain.end !== tokens.length) denied('无法确认 SHOW CREATE TABLE 的数据库范围')
    checkRelation(database, chain)
    return
  }
  if (kind !== 'TABLES' && !['COLUMNS', 'FIELDS', 'INDEX', 'INDEXES', 'KEYS'].includes(kind)) {
    denied('仅允许当前数据库的 SHOW TABLES / COLUMNS / INDEX / CREATE TABLE')
  }
  if (kind !== 'TABLES') {
    if (!['FROM', 'IN'].includes(keyword(tokens[i++]))) denied('SHOW 缺少表名')
    const chain = identifierChain(tokens, i)
    if (!chain) denied('SHOW 表名无法解析')
    checkRelation(database, chain)
    i = chain.end
  }
  if (['FROM', 'IN'].includes(keyword(tokens[i]))) {
    const schema = tokens[++i]
    if (!schema?.ident) denied('SHOW 数据库名无法解析')
    checkDatabase(database, schema.value)
    i++
  }
  if (i !== tokens.length) {
    // WHERE expressions could contain arbitrary subqueries; use db_query SELECT instead.
    if (keyword(tokens[i]) !== 'LIKE' || i + 2 !== tokens.length || tokens[i + 1].ident || !tokens[i + 1].quoted) {
      denied('SHOW 仅支持 LIKE 字符串筛选；复杂筛选请使用当前库内 SELECT')
    }
  }
}

function validateMySQLSQL(sql, database) {
  const tokens = tokenize(sql)
  if (!tokens.length) denied('空 SQL')
  if (keyword(tokens[0]) === 'SHOW') return validateShow(tokens, database)

  const aliases = new Set()
  const relationStarts = new Set(['FROM', 'JOIN', 'UPDATE', 'INTO', 'TABLE', 'DESC', 'DESCRIBE'])
  const clauseEnds = new Set(['WHERE', 'GROUP', 'ORDER', 'HAVING', 'LIMIT', 'UNION', 'EXCEPT', 'INTERSECT', 'SET', 'VALUES', 'RETURNING', 'WINDOW', 'FOR'])
  const reserved = new Set([...relationStarts, ...clauseEnds, 'ON', 'USING', 'LEFT', 'RIGHT', 'INNER', 'OUTER', 'CROSS', 'NATURAL', 'AS', 'SELECT', 'WITH'])
  // Track FROM lists at each nesting depth, including subqueries and comma joins.
  const stack = [{ from: false, expect: false }]
  for (let i = 0; i < tokens.length; i++) {
    const token = tokens[i]
    const word = keyword(token)
    const state = stack.at(-1)
    if (token.value === '(' && !token.quoted) {
      const derived = state.expect
      if (derived && !['SELECT', 'WITH'].includes(keyword(tokens[i + 1]))) denied('FROM/JOIN 中的括号仅支持 SELECT/WITH 子查询')
      state.expect = false
      stack.push({ from: false, expect: false, derived })
      continue
    }
    if (token.value === ')' && !token.quoted) {
      if (stack.length === 1) denied('SQL 括号不匹配')
      const closed = stack.pop()
      if (closed.derived) {
        let alias = i + 1
        if (keyword(tokens[alias]) === 'AS') alias++
        if (tokens[alias]?.ident && !reserved.has(keyword(tokens[alias]))) aliases.add(tokens[alias].value)
      }
      continue
    }
    if (clauseEnds.has(word)) { state.from = false; state.expect = false }
    if ((word === 'DESC' || word === 'DESCRIBE') && i !== 0 && keyword(tokens[i - 1]) !== 'EXPLAIN') continue
    if (relationStarts.has(word)) {
      if (word === 'FROM' || word === 'JOIN') state.from = true
      state.expect = true
      continue
    }
    if (token.value === ',' && !token.quoted && state.from) { state.expect = true; continue }
    // EXPLAIN table is distinct from EXPLAIN SELECT / WITH.
    if (word === 'EXPLAIN' && tokens[i + 1]?.ident && !['SELECT', 'WITH', 'FORMAT', 'ANALYZE'].includes(keyword(tokens[i + 1]))) {
      state.expect = true
      continue
    }
    if (!state.expect) continue
    if (word === 'LATERAL') continue
    const chain = identifierChain(tokens, i)
    if (!chain) denied('无法确认 SQL 表名的数据库范围')
    checkRelation(database, chain)
    aliases.add(chain.parts.at(-1))
    let alias = chain.end
    if (keyword(tokens[alias]) === 'AS') alias++
    if (tokens[alias]?.ident && !reserved.has(keyword(tokens[alias]))) aliases.add(tokens[alias].value)
    state.expect = false
    i = chain.end - 1
  }
  if (stack.length !== 1) denied('SQL 括号不匹配')

  // Also covers database-qualified routines and database.table.column expressions.
  // Two-part column names may use a table/alias, but relation names were checked above.
  for (let i = 0; i < tokens.length; i++) {
    const chain = identifierChain(tokens, i)
    if (!chain) continue
    if (chain.parts.length >= 3) checkDatabase(database, chain.parts[0])
    if (chain.parts.length === 2 && chain.parts[0] !== database) {
      if (tokens[chain.end]?.value === '(' || !aliases.has(chain.parts[0])) checkDatabase(database, chain.parts[0])
    }
    i = chain.end - 1
  }
}

/** Used by the single gateway entry point, covering tools and the web tables API. */
export function assertDatabaseScope(connection, operation, args = []) {
  // Only an explicit boolean false opts out; old configurations remain protected.
  if (connection?.type !== 'mysql' || connection.restrictDatabase === false) return
  const database = connection.database
  if (typeof database !== 'string' || !database.trim()) denied('MySQL 连接必须配置明确的数据库名，不能使用账号权限作为访问范围')
  const value = (flag) => {
    const index = args.indexOf(flag)
    return index < 0 ? '' : String(args[index + 1] ?? '')
  }
  if (operation === 'tables' || operation === 'describe') {
    const schema = value('--schema')
    if (schema) checkDatabase(database, schema)
    const table = value('--table')
    if (operation === 'describe' && (!table || /[.`]/.test(table))) denied('表名不能包含数据库前缀或反引号')
  } else if (operation === 'query' || operation === 'write') {
    validateMySQLSQL(value('--sql'), database)
  }
}
