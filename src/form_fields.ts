/*
 * @adonisjs/bodyparser
 *
 * (c) AdonisJS
 *
 * For the full copyright and license information, please view the LICENSE
 * file that was distributed with this source code.
 */

import lodash from '@poppinss/utils/lodash'
import { Exception, RuntimeException } from '@poppinss/utils'
import { MultipartFile } from './multipart/file.js'

const PROTOTYPE_POLLUTING_KEYS = new Set(['__proto__', 'prototype', 'constructor'])
export const MAX_FORM_FIELD_DEPTH = 100
const MAX_ARRAY_INDEX = 100

/**
 * Same rule as lodash `isIndex` to decide if a path segment
 * creates an array
 */
const ARRAY_INDEX = /^(?:0|[1-9]\d*)$/

/**
 * Returns a customizer for `lodash.setWith` that never walks into
 * an inherited property. For an inherited object, the customizer
 * creates a new container. In each other case, it returns `undefined`
 * so that lodash uses its own default.
 */
function ownPropertiesOnly(keyPath: string[]) {
  let index = 0
  return (value: unknown, segment: string, parent: object) => {
    const nextSegment = keyPath[++index]
    const isObject = value !== null && (typeof value === 'object' || typeof value === 'function')
    if (!isObject || Object.hasOwn(parent, segment)) {
      return undefined
    }
    return ARRAY_INDEX.test(nextSegment) ? [] : {}
  }
}

/**
 * A jar of form fields to store form data by handling
 * array gracefully
 */
export class FormFields {
  #fields: any = Object.create(null)
  #config: { convertEmptyStringsToNull: boolean; maxDepth?: number }
  #maxDepth: number

  constructor(config: { convertEmptyStringsToNull: boolean; maxDepth?: number }) {
    this.#config = config
    this.#maxDepth = config.maxDepth ?? MAX_FORM_FIELD_DEPTH
    if (!Number.isSafeInteger(this.#maxDepth) || this.#maxDepth < 1) {
      throw new RuntimeException('"maxDepth" must be a positive integer')
    }
  }

  /**
   * Add a new key/value pair. The keys with array like
   * expressions are handled properly.
   *
   * @example
   * ```
   * formfields.add('username', 'virk')
   *
   * // array
   * formfields.add('username[]', 'virk')
   * formfields.add('username[]', 'nikk')
   *
   * // Indexed keys are orderd properly
   * formfields.add('username[1]', 'virk')
   * formfields.add('username[0]', 'nikk')
   * ```
   */
  add(key: string, value: any): void {
    let isArray = false

    /**
     * Convert empty strings to null
     */
    if (this.#config.convertEmptyStringsToNull && value === '') {
      value = null
    }

    /**
     * Drop `[]` without indexes, since lodash `_.set` and
     * `_.get` methods needs the index or plain key.
     */
    key = key.replace(/\[]$/, () => {
      isArray = true
      return ''
    })

    const keyPath = lodash.toPath(key)
    if (keyPath.length > this.#maxDepth) {
      throw new Exception(`Invalid form field, maximum nesting depth is ${this.#maxDepth}`, {
        status: 413,
        code: 'E_REQUEST_ENTITY_TOO_LARGE',
      })
    }
    if (keyPath.some((segment) => PROTOTYPE_POLLUTING_KEYS.has(segment))) {
      return
    }

    let parent: any = this.#fields
    for (const [index, segment] of keyPath.entries()) {
      if (parent instanceof MultipartFile) {
        throw new Exception('Invalid multipart field name', {
          status: 400,
          code: 'E_INVALID_MULTIPART_REQUEST',
        })
      }
      // A missing parent becomes an array when the next segment is numeric.
      if (
        index > 0 &&
        ARRAY_INDEX.test(segment) &&
        Number(segment) > MAX_ARRAY_INDEX &&
        (!parent || Object.getPrototypeOf(parent) !== Object.prototype)
      ) {
        throw new Exception(`Invalid form field, maximum array index is ${MAX_ARRAY_INDEX}`, {
          status: 413,
          code: 'E_REQUEST_ENTITY_TOO_LARGE',
        })
      }
      parent =
        parent && typeof parent === 'object' && Object.hasOwn(parent, segment)
          ? parent[segment]
          : undefined
    }

    /**
     * Check to see if value exists or set it (if missing)
     */
    const existingValue = lodash.has(this.#fields, keyPath)
      ? lodash.get(this.#fields, keyPath)
      : undefined

    if (!existingValue) {
      lodash.setWith(this.#fields, keyPath, isArray ? [value] : value, ownPropertiesOnly(keyPath))
      return
    }

    /**
     * Mutate existing value if it's an array
     */
    if (Array.isArray(existingValue)) {
      existingValue.push(value)
      return
    }

    /**
     * Set new value + existing value
     */
    lodash.setWith(this.#fields, keyPath, [existingValue, value], ownPropertiesOnly(keyPath))
  }

  /**
   * Returns the copy of form fields
   */
  get() {
    return this.#fields
  }
}
