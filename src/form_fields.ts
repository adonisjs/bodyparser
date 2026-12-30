/*
 * @adonisjs/bodyparser
 *
 * (c) AdonisJS
 *
 * For the full copyright and license information, please view the LICENSE
 * file that was distributed with this source code.
 */

import lodash from '@poppinss/utils/lodash'
import { Exception, RuntimeException } from '@poppinss/utils/exception'
import { MultipartFile } from './multipart/file.ts'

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

/** Default budget for containers, object properties and array slots per request. */
export const MAX_FORM_FIELD_UNITS = 10_000

/**
 * Shared by every field collection belonging to one multipart request.
 * Allocations are never refunded, even when a later field replaces a value.
 */
export class FormFieldsBudget {
  #remaining: number

  constructor(limit = MAX_FORM_FIELD_UNITS) {
    if (!Number.isSafeInteger(limit) || limit < 1) {
      throw new RuntimeException('"maxFieldUnits" must be a positive integer')
    }
    this.#remaining = limit
  }

  reserve(units: number) {
    if (units > this.#remaining) {
      throw new Exception('Multipart field allocation budget exceeded', {
        status: 413,
        code: 'E_REQUEST_ENTITY_TOO_LARGE',
      })
    }
    this.#remaining -= units
  }
}

/**
 * A collection of form fields that stores form data while handling
 * arrays gracefully
 */
export class FormFields {
  /**
   * Internal storage for form fields
   */
  #fields: any = Object.create(null)

  #normalizer?: (value: string) => string | null
  #maxDepth: number
  #budget: FormFieldsBudget

  /**
   * Creates a new FormFields instance for collecting form data.
   *
   * @param normalizer - Optional normalizer function to process string values
   * @param maxDepth - Maximum number of path segments in a field name
   * @param budget - Allocation budget shared by the request field collections
   */
  constructor(
    normalizer?: (value: string) => string | null,
    maxDepth = MAX_FORM_FIELD_DEPTH,
    budget = new FormFieldsBudget()
  ) {
    if (!Number.isSafeInteger(maxDepth) || maxDepth < 1) {
      throw new RuntimeException('"maxDepth" must be a positive integer')
    }
    this.#normalizer = normalizer
    this.#maxDepth = maxDepth
    this.#budget = budget
  }

  /**
   * Estimate the allocations made by setWith without creating any containers.
   * Missing parents are represented by an array flag and a zero length.
   * Filling an existing array hole is free: its slot was already reserved.
   */
  #allocationCost(keyPath: string[]): number {
    let parent: any = this.#fields
    let isArray = false
    let length = 0
    let units = 0

    for (let index = 0; index < keyPath.length; index++) {
      const segment = keyPath[index]
      const owns = parent !== undefined && Object.hasOwn(parent, segment)
      if (isArray && ARRAY_INDEX.test(segment) && Number(segment) < 4_294_967_295) {
        units += Math.max(0, Number(segment) + 1 - length)
      } else if (!owns) {
        units++
      }

      if (index === keyPath.length - 1) {
        break
      }

      const child = owns ? parent[segment] : undefined
      if (child !== null && (typeof child === 'object' || typeof child === 'function')) {
        parent = child
        isArray = Array.isArray(child)
        length = isArray ? child.length : 0
      } else {
        units++ // The missing or scalar parent becomes a new container.
        parent = undefined
        isArray = ARRAY_INDEX.test(keyPath[index + 1])
        length = 0
      }
    }
    return units
  }

  /**
   * Validate a key/value update and compute its budget cost without mutating
   * fields or reserving units.
   */
  #prepareAdd(key: string, value: any): { cost: number; apply: () => void } | null {
    let isArray = false

    /**
     * Convert empty strings to null
     */
    if (this.#normalizer && typeof value === 'string') {
      value = this.#normalizer(value)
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
      return null
    }

    let parent: any = this.#fields
    for (const [index, segment] of keyPath.entries()) {
      if (parent instanceof MultipartFile || (Array.isArray(parent) && segment === 'length')) {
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
    const hasExistingValue = lodash.has(this.#fields, keyPath)
    const existingValue = hasExistingValue ? lodash.get(this.#fields, keyPath) : undefined

    if (!hasExistingValue || existingValue === undefined) {
      return {
        cost: this.#allocationCost(keyPath) + (isArray ? 2 : 0),
        apply: () => {
          lodash.setWith(
            this.#fields,
            keyPath,
            isArray ? [value] : value,
            ownPropertiesOnly(keyPath)
          )
        },
      }
    }

    /**
     * Mutate existing value if it's an array
     */
    if (Array.isArray(existingValue)) {
      return {
        cost: 1,
        apply: () => {
          existingValue.push(value)
        },
      }
    }

    /**
     * Set new value + existing value
     */
    return {
      cost: this.#allocationCost(keyPath) + 3,
      apply: () => {
        lodash.setWith(this.#fields, keyPath, [existingValue, value], ownPropertiesOnly(keyPath))
      },
    }
  }

  /**
   * Add a key/value pair across collections sharing one budget atomically,
   * reserving the combined cost before mutating any collection.
   */
  static addAll(collections: FormFields[], key: string, value: any): void {
    if (collections.length === 0) {
      return
    }

    const applyOps: Array<() => void> = []
    const budget = collections[0].#budget
    let totalCost = 0

    for (const collection of collections) {
      if (collection.#budget !== budget) {
        throw new RuntimeException('FormFields.addAll requires collections sharing one budget')
      }

      const op = collection.#prepareAdd(key, value)
      if (!op) {
        continue
      }

      totalCost += op.cost
      applyOps.push(op.apply)
    }

    if (totalCost > 0) {
      budget.reserve(totalCost)
    }

    for (const apply of applyOps) {
      apply()
    }
  }

  /**
   * Add a new key/value pair. The keys with array-like
   * expressions are handled properly.
   *
   * @param key - The field name, can include array notation
   * @param value - The field value
   *
   * @example
   * ```
   * formfields.add('username', 'virk')
   *
   * // array
   * formfields.add('username[]', 'virk')
   * formfields.add('username[]', 'nikk')
   *
   * // Indexed keys are ordered properly
   * formfields.add('username[1]', 'virk')
   * formfields.add('username[0]', 'nikk')
   * ```
   */
  add(key: string, value: any): void {
    const prepared = this.#prepareAdd(key, value)
    if (!prepared) {
      return
    }

    this.#budget.reserve(prepared.cost)
    prepared.apply()
  }

  /**
   * Returns the collected form fields as an object.
   *
   * @example
   * ```ts
   * const fields = new FormFields()
   * fields.add('username', 'virk')
   * fields.add('tags[]', 'node')
   * fields.add('tags[]', 'typescript')
   *
   * console.log(fields.get())
   * // { username: 'virk', tags: ['node', 'typescript'] }
   * ```
   */
  get() {
    return this.#fields
  }
}
