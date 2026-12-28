import test from 'node:test'
import assert from 'node:assert/strict'
import { assertDatabaseScope } from '../lib/database-scope.js'

const connection = { type: 'mysql', database: 'A', allowSchemas: ['B'] }
const sql = (query, operation = 'query') => assertDatabaseScope(connection, operation, ['--sql', query])

test('current database SQL, aliases, strings and nested queries are allowed', () => {
  for (const query of [
    'SELECT * FROM items',
    'SELECT * FROM A.items',
    'SELECT a.id FROM A.items AS a',
    'SELECT items.id FROM items',
    'SELECT A.items.id FROM A.items',
    'SELECT t.id FROM (SELECT id FROM A.items) AS t',
    'SELECT x.id FROM A.items x JOIN A.other y ON x.id=y.id',
    "SELECT 'B.items', 'it''s B.items' FROM A.items;",
    'SELECT * FROM `A`.`items`',
    'SELECT * FROM A.items, A.other',
    'SELECT * FROM A.items ORDER BY id DESC, name',
    'SELECT * FROM `B.items`',
    'WITH x AS (SELECT * FROM A.items) SELECT x.id FROM x',
    'SHOW TABLES FROM A',
    "SHOW FULL TABLES IN `A` LIKE 'B%'",
    'SHOW COLUMNS FROM A.items',
    'SHOW COLUMNS FROM items FROM A',
    'SHOW INDEX FROM items IN A',
    'SHOW CREATE TABLE A.items',
    'DESC A.items',
    'EXPLAIN SELECT * FROM A.items',
    'EXPLAIN A.items',
  ]) assert.doesNotThrow(() => sql(query), query)
  for (const query of [
    "UPDATE A.items SET name='B.items' WHERE id=1",
    'INSERT INTO A.items (id) VALUES (1)',
    'DELETE FROM A.items WHERE id=1',
  ]) assert.doesNotThrow(() => sql(query, 'write'), query)
})

test('other databases cannot be reached by qualification, joins, subqueries or SHOW', () => {
  for (const query of [
    'SELECT * FROM B.items',
    'SELECT * FROM `B` . `items`',
    'SELECT * FROM A.items JOIN B.items ON 1=1',
    'SELECT * FROM A.items, B.items',
    'SELECT * FROM A.items WHERE id IN (SELECT id FROM B.items)',
    'WITH x AS (SELECT * FROM B.items) SELECT * FROM x',
    'SELECT * FROM A.items B JOIN B.items x ON 1=1',
    'SELECT * FROM A.items B, B.items',
    'SELECT * FROM A.items B JOIN (B.items) ON 1=1',
    'SELECT B.items.id FROM A.items',
    'SELECT B.secret_function() FROM A.items B',
    'SHOW TABLES FROM B',
    'SHOW FULL TABLES IN B',
    'SHOW COLUMNS FROM B.items',
    'SHOW COLUMNS FROM items FROM B',
    'SHOW INDEX FROM items IN B',
    'SHOW CREATE TABLE B.items',
    'SHOW DATABASES',
    'SHOW TABLE STATUS FROM B',
    'DESC B.items',
    'EXPLAIN B.items',
    'SELECT * FROM A.items /*! UNION SELECT * FROM B.items */',
    'SELECT * FROM A.items # UNION SELECT * FROM B.items',
    'SELECT * FROM A.items -- comment',
    'SELECT * FROM A.items; SELECT * FROM B.items',
    'SELECT * FROM "B"."items"',
    "SELECT 'back\\slash' FROM A.items",
  ]) {
    assert.throws(() => sql(query), /数据库范围限制/, query)
  }
  for (const query of [
    'UPDATE B.items SET id=2 WHERE id=1',
    'INSERT INTO B.items VALUES (1)',
    'DELETE FROM B.items WHERE id=1',
  ]) assert.throws(() => sql(query, 'write'), /数据库范围限制/, query)
})

test('metadata schema overrides cannot expand the configured database', () => {
  for (const operation of ['tables', 'describe']) {
    const args = operation === 'describe' ? ['--table', 'items'] : []
    assert.doesNotThrow(() => assertDatabaseScope(connection, operation, args))
    assert.doesNotThrow(() => assertDatabaseScope(connection, operation, [...args, '--schema', 'A']))
    assert.throws(() => assertDatabaseScope(connection, operation, [...args, '--schema', 'B']), /不能访问/)
  }
  assert.throws(() => assertDatabaseScope(connection, 'describe', ['--table', 'B.items']), /表名不能/)
})

test('missing MySQL database fails closed; other database types are unchanged', () => {
  assert.throws(() => assertDatabaseScope({ type: 'mysql', database: '' }, 'query', ['--sql', 'SELECT 1']), /必须配置/)
  assert.doesNotThrow(() => assertDatabaseScope({ type: 'postgres', database: 'A' }, 'query', ['--sql', 'SELECT * FROM B.items']))
  assert.doesNotThrow(() => assertDatabaseScope({ type: 'sqlite', database: 'A.sqlite' }, 'query', ['--sql', 'SELECT 1']))
})

test('explicit opt-out allows cross-database SQL and metadata', () => {
  const unrestricted = { ...connection, restrictDatabase: false }
  assert.doesNotThrow(() => assertDatabaseScope(unrestricted, 'query', ['--sql', 'SELECT * FROM B.items']))
  assert.doesNotThrow(() => assertDatabaseScope(unrestricted, 'write', ['--sql', 'UPDATE B.items SET id=2 WHERE id=1']))
  for (const operation of ['tables', 'describe']) {
    assert.doesNotThrow(() => assertDatabaseScope(unrestricted, operation, ['--schema', 'B', '--table', 'items']))
  }
  assert.doesNotThrow(() => assertDatabaseScope(unrestricted, 'query', ['--sql', 'SHOW DATABASES']))
  assert.doesNotThrow(() => assertDatabaseScope({ ...unrestricted, database: '' }, 'query', ['--sql', 'SELECT 1']))
})

test('restriction remains on unless explicitly set to boolean false', () => {
  for (const restrictDatabase of [undefined, true, null, 0, 'false']) {
    const restricted = { ...connection, restrictDatabase }
    assert.throws(() => assertDatabaseScope(restricted, 'query', ['--sql', 'SELECT * FROM B.items']), /不能访问/)
  }
})