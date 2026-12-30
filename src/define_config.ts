/*
 * @adonisjs/bodyparser
 *
 * (c) AdonisJS
 *
 * For the full copyright and license information, please view the LICENSE
 * file that was distributed with this source code.
 */

import { MAX_FORM_FIELD_DEPTH, MAX_FORM_FIELD_UNITS } from './form_fields.js'
import { DEFAULT_CONTENT_ENCODINGS } from './parsers/read_body.js'
import { BodyParserConfig, BodyParserOptionalConfig } from './types.js'

/**
 * Define config for the bodyparser middleware. Your defined config will be
 * merged with the default config
 */
export function defineConfig(config: BodyParserOptionalConfig): BodyParserConfig {
  return {
    allowedMethods: config.allowedMethods || ['POST', 'PUT', 'PATCH', 'DELETE'],

    form: {
      contentEncodings: [...DEFAULT_CONTENT_ENCODINGS],
      encoding: 'utf-8',
      limit: '1mb',
      queryString: {},
      types: ['application/x-www-form-urlencoded'],
      convertEmptyStringsToNull: true,
      ...config.form,
    },

    json: {
      contentEncodings: [...DEFAULT_CONTENT_ENCODINGS],
      encoding: 'utf-8',
      limit: '1mb',
      strict: true,
      types: [
        'application/json',
        'application/json-patch+json',
        'application/vnd.api+json',
        'application/csp-report',
      ],
      convertEmptyStringsToNull: true,
      ...config.json,
    },

    raw: {
      contentEncodings: [...DEFAULT_CONTENT_ENCODINGS],
      encoding: 'utf-8',
      limit: '1mb',
      types: ['text/*'],
      ...config.raw,
    },

    multipart: {
      autoProcess: true,
      processManually: [],
      encoding: 'utf-8',
      maxFields: 1000,
      maxDepth: MAX_FORM_FIELD_DEPTH,
      maxFieldUnits: MAX_FORM_FIELD_UNITS,
      limit: '20mb',
      types: ['multipart/form-data'],
      convertEmptyStringsToNull: true,
      ...config.multipart,
    },
  }
}
