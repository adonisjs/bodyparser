/*
 * @adonisjs/bodyparser
 *
 * (c) AdonisJS
 *
 * For the full copyright and license information, please view the LICENSE
 * file that was distributed with this source code.
 */

import { test } from '@japa/runner'
import { FormFields, FormFieldsBudget } from '../src/form_fields.ts'
import { MultipartFile } from '../src/multipart/file.ts'
import { formBodyNormalizers } from '../src/utils.ts'

test.group('Form Fields Parser', () => {
  test('do not allow form fields to mutate a previously parsed file', ({ assert }) => {
    const fields = new FormFields()
    const file = new MultipartFile(
      { fieldName: 'file', clientName: 'payload.exe', headers: {} },
      {}
    )
    file.size = 2_000_000
    fields.add('file', file)

    for (const name of [
      'file[size]',
      'file[allowedExtensions]',
      'file[sizeValidator][validated]',
    ]) {
      assert.throws(() => fields.add(name, '1'), 'Invalid multipart field name')
    }

    assert.equal(file.size, 2_000_000)
    assert.isUndefined(file.allowedExtensions)

    fields.add('documents[0]', file)
    assert.throws(() => fields.add('documents[0][size]', '1'), 'Invalid multipart field name')
  })

  test('allow numeric keys on existing objects', ({ assert }) => {
    const formFields = new FormFields()
    formFields.add('sales[total]', '40')
    formFields.add('sales[2025]', '25')

    assert.deepEqual(formFields.get().sales, { total: '40', 2025: '25' })
  })

  test('reject array indices that create oversized sparse arrays', ({ assert }) => {
    const formFields = new FormFields()
    formFields.add('documents[100]', 'valid')

    for (const key of ['documents[101]', 'documents[4294967294]', 'documents.items.4294967294']) {
      assert.throws(() => formFields.add(key, 'invalid'), 'maximum array index is 100')
    }

    assert.equal(formFields.get().documents.length, 101)
  })

  test('reject field names that exceed the maximum nesting depth', ({ assert }) => {
    const formFields = new FormFields()
    formFields.add('f' + '[a]'.repeat(99), 'valid')

    for (const key of ['f' + '[a]'.repeat(100), 'f' + '.a'.repeat(2_000)]) {
      assert.throws(
        () => formFields.add(key, 'invalid'),
        'Invalid form field, maximum nesting depth is 100'
      )
    }

    assert.equal(Object.keys(formFields.get()).length, 1)
  })

  test('allow a configured nesting depth and reject invalid settings', ({ assert }) => {
    const shallowFields = new FormFields(undefined, 2)
    shallowFields.add('f[a]', 'valid')
    assert.throws(() => shallowFields.add('f[a][b]', 'invalid'), 'maximum nesting depth is 2')

    const deepFields = new FormFields(undefined, 150)
    deepFields.add('f' + '[a]'.repeat(100), 'valid')

    for (const maxDepth of [0, -1, 1.5, Number.POSITIVE_INFINITY]) {
      assert.throws(
        () => new FormFields(undefined, maxDepth),
        '"maxDepth" must be a positive integer'
      )
    }
  })

  test('add a plain key value pair to form fields', ({ assert }) => {
    const formFields = new FormFields()
    formFields.add('name', 'foo')
    assert.deepEqual(formFields.get(), { name: 'foo' })
  })

  test('add an array of key value pair to form fields', ({ assert }) => {
    const formFields = new FormFields()
    formFields.add('name[]', 'foo')
    assert.deepEqual(formFields.get(), { name: ['foo'] })
  })

  test('add an array of key value pair to form fields multiple times', ({ assert }) => {
    const formFields = new FormFields()
    formFields.add('name[]', 'foo')
    formFields.add('name[]', 'bar')
    assert.deepEqual(formFields.get(), { name: ['foo', 'bar'] })
  })

  test('add a key with nested arrays', ({ assert }) => {
    const formFields = new FormFields()
    formFields.add('user[email]', 'foo@bar.com')
    formFields.add('user[age]', 22)
    assert.deepEqual(formFields.get(), { user: { email: 'foo@bar.com', age: 22 } })
  })

  test('add a key with deep nested arrays', ({ assert }) => {
    const formFields = new FormFields()
    formFields.add('user[email[]]', 'foo@bar.com')
    formFields.add('user[email[]]', 'foo@baz.com')
    formFields.add('user[age]', 22)
    assert.deepEqual(formFields.get(), { user: { email: ['foo@bar.com', 'foo@baz.com'], age: 22 } })
  })

  test('add arrays with indexes', ({ assert }) => {
    const formFields = new FormFields()
    formFields.add('user[1]', 'bar@baz.com')
    formFields.add('user[0]', 'foo@baz.com')
    assert.deepEqual(formFields.get(), { user: ['foo@baz.com', 'bar@baz.com'] })
  })

  test('convert empty string to null', ({ assert }) => {
    const formFields = new FormFields(formBodyNormalizers.convertToNull)
    formFields.add('username', '')
    assert.deepEqual(formFields.get(), { username: null })
  })

  test('convert empty string to null inside an object', ({ assert }) => {
    const formFields = new FormFields(formBodyNormalizers.convertToNull)
    formFields.add('user.username', '')
    assert.deepEqual(formFields.get(), { user: { username: null } })
  })

  test('convert empty string to null inside an array', ({ assert }) => {
    const formFields = new FormFields(formBodyNormalizers.convertToNull)
    formFields.add('user[]', '')
    assert.deepEqual(formFields.get(), { user: [null] })
  })

  test('convert empty string to null inside an index array', ({ assert }) => {
    const formFields = new FormFields(formBodyNormalizers.convertToNull)
    formFields.add('user[2]', '')
    assert.deepEqual(formFields.get(), { user: [undefined, undefined, null] })
  })

  test('convert empty string to null inside an array of objects', ({ assert }) => {
    const formFields = new FormFields(formBodyNormalizers.convertToNull)
    formFields.add('user[0].username', '')
    assert.deepEqual(formFields.get(), { user: [{ username: null }] })
  })

  test('keep an empty first value when a field is repeated', ({ assert }) => {
    const formFields = new FormFields(formBodyNormalizers.convertToNull)
    formFields.add('username', '')
    formFields.add('username', 'virk')
    assert.deepEqual(formFields.get(), { username: [null, 'virk'] })
  })

  test('keep an empty first value when a nested field is repeated', ({ assert }) => {
    const formFields = new FormFields()
    formFields.add('user.username', '')
    formFields.add('user.username', 'virk')
    assert.deepEqual(formFields.get(), { user: { username: ['', 'virk'] } })
  })

  test('trim whitespaces', ({ assert }) => {
    const formFields = new FormFields(formBodyNormalizers.trimWhitespacesAndConvertToNull)
    formFields.add('username', '     hello')
    assert.deepEqual(formFields.get(), { username: 'hello' })
  })

  test('trim whitespaces and convert to null', ({ assert }) => {
    const formFields = new FormFields(formBodyNormalizers.trimWhitespacesAndConvertToNull)
    formFields.add('username', '     ')
    assert.deepEqual(formFields.get(), { username: null })
  })

  test('should not pollute Object.prototype with __proto__ property', ({ assert }) => {
    const formFields = new FormFields()
    formFields.add('__proto__.polluted', 'yes')

    const clean: Record<string, any> = {}
    assert.isUndefined(clean['polluted'])
  })

  test('should not pollute Object.prototype with nested __proto__ property', ({ assert }) => {
    const formFields = new FormFields()
    formFields.add('user.__proto__.polluted', 'yes')

    const clean: Record<string, any> = {}
    assert.isUndefined(clean['polluted'])
    assert.deepEqual(formFields.get(), {})
  })

  test('should not pollute Object.prototype with nested __proto__ property in bracket notation', ({
    assert,
  }) => {
    const formFields = new FormFields()
    formFields.add('user[__proto__][polluted]', 'yes')

    const clean: Record<string, any> = {}
    assert.isUndefined(clean['polluted'])
    assert.deepEqual(formFields.get(), {})
  })

  test('should not pollute Object.prototype with constructor.prototype', ({ assert }) => {
    const formFields = new FormFields()
    formFields.add('constructor.prototype.polluted2', 'yes')

    const clean: Record<string, any> = {}
    assert.isUndefined(clean['polluted2'])
  })

  test('should not pollute Object.prototype with nested constructor.prototype', ({ assert }) => {
    const formFields = new FormFields()
    formFields.add('user.constructor.prototype.polluted2', 'yes')

    const clean: Record<string, any> = {}
    assert.isUndefined(clean['polluted2'])
    assert.deepEqual(formFields.get(), {})
  })

  test('should not write to inherited builtins through a nested key', ({ assert }) => {
    const formFields = new FormFields()
    formFields.add('a[toString][call]', '1')
    formFields.add('b[hasOwnProperty][nonce]', 'known')
    formFields.add('c[0][push][polluted]', 'yes')

    assert.isFunction(Object.prototype.toString.call)
    assert.isUndefined((Object.prototype.hasOwnProperty as any).nonce)
    assert.isUndefined((Array.prototype.push as any).polluted)
    assert.deepEqual(JSON.parse(JSON.stringify(formFields.get())), {
      a: { toString: { call: '1' } },
      b: { hasOwnProperty: { nonce: 'known' } },
      c: [{ push: { polluted: 'yes' } }],
    })
  })

  test('should create an array for an index segment after an inherited key', ({ assert }) => {
    const formFields = new FormFields()
    formFields.add('a[toString][0]', '1')
    formFields.add('a[valueOf][01]', '2')

    assert.deepEqual(JSON.parse(JSON.stringify(formFields.get())), {
      a: { toString: ['1'], valueOf: { '01': '2' } },
    })
  })

  test('should combine repeated inherited keys as own values', ({ assert }) => {
    const formFields = new FormFields()
    formFields.add('a[toString]', '1')
    formFields.add('a[toString]', '2')

    assert.isFunction(Object.prototype.toString.call)
    assert.deepEqual(JSON.parse(JSON.stringify(formFields.get())), { a: { toString: ['1', '2'] } })
  })
  test('reserve cumulative allocations before changing fields', ({ assert }) => {
    const fields = new FormFields(undefined, undefined, new FormFieldsBudget(12))
    fields.add('first[3][3]', 'a') // Two arrays, eight slots and one root property = 11
    assert.equal(fields.get().first[3][3], 'a')
    assert.throws(() => fields.add('second[0]', 'b'), /allocation budget exceeded/)
    assert.notProperty(fields.get(), 'second')
    fields.add('plain', 'ok')
    assert.equal(fields.get().plain, 'ok')
  })

  test('charge only new slots when nested prefixes are shared', ({ assert }) => {
    const fields = new FormFields(undefined, undefined, new FormFieldsBudget(6))
    fields.add('items[3]', 'a') // One property, one array, four slots
    fields.add('items[0]', 'b')
    assert.equal(fields.get().items[0], 'b')
    assert.throws(() => fields.add('items[4]', 'c'), /allocation budget exceeded/)
    assert.lengthOf(fields.get().items, 4)
  })

  test('charge array appends and scalar conversions to the budget', ({ assert }) => {
    const fields = new FormFields(undefined, undefined, new FormFieldsBudget(5))
    fields.add('tags', 'a')
    fields.add('tags', 'b') // Property + array + two slots = 4
    fields.add('tags[]', 'c')
    assert.deepEqual(fields.get(), { tags: ['a', 'b', 'c'] })
    assert.throws(() => fields.add('tags[]', 'd'), /allocation budget exceeded/)
    assert.deepEqual(fields.get(), { tags: ['a', 'b', 'c'] })

    const freshArray = new FormFields(undefined, undefined, new FormFieldsBudget(3))
    freshArray.add('tags[]', 'a') // Property + array + one slot = 3
    assert.deepEqual(freshArray.get(), { tags: ['a'] })
    assert.throws(() => freshArray.add('x', 'b'), /allocation budget exceeded/)
    assert.notProperty(freshArray.get(), 'x')
  })

  test('charge string-index replacement arrays and inherited-key arrays to the budget', ({
    assert,
  }) => {
    const stringIndex = new FormFields(undefined, undefined, new FormFieldsBudget(106))
    stringIndex.add('a', 'x'.repeat(101)) // 1 property
    stringIndex.add('a[100]', 'y') // Replacement array (1) + 101 slots + [existing, value] (3) = 105
    assert.deepEqual(stringIndex.get().a[100], ['x', 'y'])
    assert.throws(() => stringIndex.add('b', '1'), /allocation budget exceeded/)
    assert.notProperty(stringIndex.get(), 'b')

    const inheritedKey = new FormFields(undefined, undefined, new FormFieldsBudget(106))
    inheritedKey.add('a.b', '1') // a + {} + b = 3
    inheritedKey.add('a[toString][100]', 'y') // Own property + array + 101 slots = 103
    assert.equal(inheritedKey.get().a.toString[100], 'y')
    assert.throws(() => inheritedKey.add('c', '1'), /allocation budget exceeded/)
    assert.notProperty(inheritedKey.get(), 'c')
  })

  test('bound cumulative nested arrays with the default budget', ({ assert }) => {
    const fields = new FormFields()
    const name = '.100'.repeat(98)
    fields.add('first' + name, 'a')
    assert.equal(Object.keys(fields.get()).length, 1)
    assert.throws(() => fields.add('second' + name, 'b'), /allocation budget exceeded/)
    assert.notProperty(fields.get(), 'second')
  })

  test('reject invalid allocation budgets', ({ assert }) => {
    for (const limit of [0, -1, 1.5, Infinity, Number.NaN, Number.MAX_SAFE_INTEGER + 1]) {
      assert.throws(() => new FormFieldsBudget(limit), /must be a positive integer/)
    }
  })

  test('charge nested object properties and replacement containers', ({ assert }) => {
    const fields = new FormFields(undefined, undefined, new FormFieldsBudget(6))
    fields.add('user', '') // One property
    fields.add('user.name.first', 'a') // Two containers and two properties
    fields.add('user.name.last', 'b') // One property
    assert.deepEqual(fields.get(), { user: { name: { first: 'a', last: 'b' } } })
    assert.throws(() => fields.add('user.age', 'c'), /allocation budget exceeded/)
    assert.notProperty(fields.get().user, 'age')
  })

  test('apply the same allocation budget to dot and bracket notation', ({ assert }) => {
    const fields = new FormFields(undefined, undefined, new FormFieldsBudget(12))
    fields.add('first.3.3', 'a')
    assert.equal(fields.get().first[3][3], 'a')
    assert.throws(() => fields.add('second[0]', 'b'), /allocation budget exceeded/)
    assert.notProperty(fields.get(), 'second')
  })
})
