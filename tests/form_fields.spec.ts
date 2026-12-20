/*
 * @adonisjs/bodyparser
 *
 * (c) AdonisJS
 *
 * For the full copyright and license information, please view the LICENSE
 * file that was distributed with this source code.
 */

import { test } from '@japa/runner'
import { FormFields } from '../src/form_fields.js'
import { MultipartFile } from '../src/multipart/file.js'

test.group('Form Fields Parser', () => {
  test('do not allow form fields to mutate a previously parsed file', ({ assert }) => {
    const fields = new FormFields({ convertEmptyStringsToNull: false })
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
    const formFields = new FormFields({ convertEmptyStringsToNull: false })
    formFields.add('sales[total]', '40')
    formFields.add('sales[2025]', '25')

    assert.deepEqual(formFields.get().sales, { total: '40', 2025: '25' })
  })

  test('reject array indices that create oversized sparse arrays', ({ assert }) => {
    const formFields = new FormFields({ convertEmptyStringsToNull: false })
    formFields.add('documents[100]', 'valid')

    for (const key of ['documents[101]', 'documents[4294967294]', 'documents.items.4294967294']) {
      assert.throws(() => formFields.add(key, 'invalid'), 'maximum array index is 100')
    }

    assert.equal(formFields.get().documents.length, 101)
  })

  test('reject field names that exceed the maximum nesting depth', ({ assert }) => {
    const formFields = new FormFields({ convertEmptyStringsToNull: false })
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
    const shallowFields = new FormFields({ convertEmptyStringsToNull: false, maxDepth: 2 })
    shallowFields.add('f[a]', 'valid')
    assert.throws(() => shallowFields.add('f[a][b]', 'invalid'), 'maximum nesting depth is 2')

    const deepFields = new FormFields({ convertEmptyStringsToNull: false, maxDepth: 150 })
    deepFields.add('f' + '[a]'.repeat(100), 'valid')

    for (const maxDepth of [0, -1, 1.5, Number.POSITIVE_INFINITY]) {
      assert.throws(
        () => new FormFields({ convertEmptyStringsToNull: false, maxDepth }),
        '"maxDepth" must be a positive integer'
      )
    }
  })

  test('add a plain key value pair to form fields', ({ assert }) => {
    const formFields = new FormFields({ convertEmptyStringsToNull: false })
    formFields.add('name', 'foo')
    assert.deepEqual(formFields.get(), { name: 'foo' })
  })

  test('add an array of key value pair to form fields', ({ assert }) => {
    const formFields = new FormFields({ convertEmptyStringsToNull: false })
    formFields.add('name[]', 'foo')
    assert.deepEqual(formFields.get(), { name: ['foo'] })
  })

  test('add an array of key value pair to form fields multiple times', ({ assert }) => {
    const formFields = new FormFields({ convertEmptyStringsToNull: false })
    formFields.add('name[]', 'foo')
    formFields.add('name[]', 'bar')
    assert.deepEqual(formFields.get(), { name: ['foo', 'bar'] })
  })

  test('add a key with nested arrays', ({ assert }) => {
    const formFields = new FormFields({ convertEmptyStringsToNull: false })
    formFields.add('user[email]', 'foo@bar.com')
    formFields.add('user[age]', 22)
    assert.deepEqual(formFields.get(), { user: { email: 'foo@bar.com', age: 22 } })
  })

  test('add a key with deep nested arrays', ({ assert }) => {
    const formFields = new FormFields({ convertEmptyStringsToNull: false })
    formFields.add('user[email[]]', 'foo@bar.com')
    formFields.add('user[email[]]', 'foo@baz.com')
    formFields.add('user[age]', 22)
    assert.deepEqual(formFields.get(), { user: { email: ['foo@bar.com', 'foo@baz.com'], age: 22 } })
  })

  test('add arrays with indexes', ({ assert }) => {
    const formFields = new FormFields({ convertEmptyStringsToNull: false })
    formFields.add('user[1]', 'bar@baz.com')
    formFields.add('user[0]', 'foo@baz.com')
    assert.deepEqual(formFields.get(), { user: ['foo@baz.com', 'bar@baz.com'] })
  })

  test('convert empty string to null', ({ assert }) => {
    const formFields = new FormFields({ convertEmptyStringsToNull: true })
    formFields.add('username', '')
    assert.deepEqual(formFields.get(), { username: null })
  })

  test('convert empty string to null inside an object', ({ assert }) => {
    const formFields = new FormFields({ convertEmptyStringsToNull: true })
    formFields.add('user.username', '')
    assert.deepEqual(formFields.get(), { user: { username: null } })
  })

  test('convert empty string to null inside an array', ({ assert }) => {
    const formFields = new FormFields({ convertEmptyStringsToNull: true })
    formFields.add('user[]', '')
    assert.deepEqual(formFields.get(), { user: [null] })
  })

  test('convert empty string to null inside an index array', ({ assert }) => {
    const formFields = new FormFields({ convertEmptyStringsToNull: true })
    formFields.add('user[2]', '')
    assert.deepEqual(formFields.get(), { user: [undefined, undefined, null] })
  })

  test('convert empty string to null inside an array of objects', ({ assert }) => {
    const formFields = new FormFields({ convertEmptyStringsToNull: true })
    formFields.add('user[0].username', '')
    assert.deepEqual(formFields.get(), { user: [{ username: null }] })
  })

  test('should not pollute Object.prototype via __proto__', ({ assert }) => {
    const formFields = new FormFields({ convertEmptyStringsToNull: false })
    formFields.add('__proto__.polluted', 'yes')

    const clean: Record<string, any> = {}
    assert.isUndefined(clean['polluted'])
  })

  test('should not pollute Object.prototype with nested __proto__ property', ({ assert }) => {
    const formFields = new FormFields({ convertEmptyStringsToNull: false })
    formFields.add('user.__proto__.polluted', 'yes')

    const clean: Record<string, any> = {}
    assert.isUndefined(clean['polluted'])
    assert.deepEqual(formFields.get(), {})
  })

  test('should not pollute Object.prototype with nested __proto__ property in bracket notation', ({
    assert,
  }) => {
    const formFields = new FormFields({ convertEmptyStringsToNull: false })
    formFields.add('user[__proto__][polluted]', 'yes')

    const clean: Record<string, any> = {}
    assert.isUndefined(clean['polluted'])
    assert.deepEqual(formFields.get(), {})
  })

  test('should not pollute Object.prototype via constructor.prototype', ({ assert }) => {
    const formFields = new FormFields({ convertEmptyStringsToNull: false })
    formFields.add('constructor.prototype.polluted2', 'yes')

    const clean: Record<string, any> = {}
    assert.isUndefined(clean['polluted2'])
  })

  test('should not pollute Object.prototype with nested constructor.prototype', ({ assert }) => {
    const formFields = new FormFields({ convertEmptyStringsToNull: false })
    formFields.add('user.constructor.prototype.polluted2', 'yes')

    const clean: Record<string, any> = {}
    assert.isUndefined(clean['polluted2'])
    assert.deepEqual(formFields.get(), {})
  })

  test('should not write to inherited builtins through a nested key', ({ assert }) => {
    const formFields = new FormFields({ convertEmptyStringsToNull: false })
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
    const formFields = new FormFields({ convertEmptyStringsToNull: false })
    formFields.add('a[toString][0]', '1')
    formFields.add('a[valueOf][01]', '2')

    assert.deepEqual(JSON.parse(JSON.stringify(formFields.get())), {
      a: { toString: ['1'], valueOf: { '01': '2' } },
    })
  })

  test('should combine repeated inherited keys as own values', ({ assert }) => {
    const formFields = new FormFields({ convertEmptyStringsToNull: false })
    formFields.add('a[toString]', '1')
    formFields.add('a[toString]', '2')

    assert.isFunction(Object.prototype.toString.call)
    assert.deepEqual(JSON.parse(JSON.stringify(formFields.get())), { a: { toString: ['1', '2'] } })
  })
})
