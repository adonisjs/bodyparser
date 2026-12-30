/*
 * @adonisjs/bodyparser
 *
 * (c) AdonisJS
 *
 * For the full copyright and license information, please view the LICENSE
 * file that was distributed with this source code.
 */

// @ts-expect-error
import multiparty from '@poppinss/multiparty'

import bytes from 'bytes'
import { Exception } from '@poppinss/utils'
import type { HttpContext } from '@adonisjs/http-server'

import debug from '../debug.js'
import { FormFields, FormFieldsBudget } from '../form_fields.js'
import { PartHandler } from './part_handler.js'
import type {
  MultipartStream,
  FileValidationOptions,
  PartHandler as PartHandlerType,
} from '../types.js'

/**
 * Multipart class offers a low level API to interact the incoming
 * HTTP request data as a stream. This makes it super easy to
 * write files to s3 without saving them to the disk first.
 */
export class Multipart {
  #ctx: HttpContext
  #config: Partial<{
    limit: string | number
    fieldsLimit: string | number
    maxFields: number
    maxDepth: number
    maxFieldUnits: number
    convertEmptyStringsToNull: boolean
  }>

  #featureFlags: {
    mergeFieldsAndFiles: boolean
  }

  /**
   * The registered handlers to handle the file uploads
   */
  #handlers: {
    [key: string]: {
      handler: PartHandlerType
      options: Partial<FileValidationOptions & { deferValidations: boolean }>
    }
  } = Object.create(null)

  /**
   * Collected fields from the multipart stream
   */
  #fields: FormFields

  /**
   * Collected files from the multipart stream. Files are only collected
   * when there is an attached listener for a given file.
   */
  #files: FormFields

  /**
   * We track the finishing of `this.onFile` async handlers
   * to make sure that `process` promise resolves for all
   * handlers to finish.
   */
  #pendingHandlers = 0

  /**
   * The reference to underlying multiparty form
   */
  #form: multiparty.Form

  /**
   * Total size limit of the multipart stream. If it goes beyond
   * the limit, then an exception will be raised.
   */
  #upperLimit?: number

  /**
   * Total size in bytes for all the fields (not the files)
   */
  #maxFieldsSize?: number

  /**
   * A track of total number of file bytes processed so far
   */
  #processedBytes: number = 0

  /**
   * Tracks if abort has already been requested for the current form.
   */
  #hasAborted = false

  /**
   * The current state of the multipart form handler
   */
  state: 'idle' | 'processing' | 'error' | 'success' = 'idle'

  constructor(
    ctx: HttpContext,
    config: Partial<{
      limit: string | number
      fieldsLimit: string | number
      maxFields: number
      maxDepth: number
      maxFieldUnits: number
      convertEmptyStringsToNull: boolean
    }> = {},
    /**
     * Will be enabled in the next major release
     */
    featureFlags: {
      mergeFieldsAndFiles: boolean
    } = {
      mergeFieldsAndFiles: false,
    }
  ) {
    this.#ctx = ctx
    this.#config = config
    this.#featureFlags = featureFlags
    const budget = new FormFieldsBudget(this.#config.maxFieldUnits)
    this.#fields = new FormFields(
      {
        convertEmptyStringsToNull: this.#config.convertEmptyStringsToNull === true,
        maxDepth: this.#config.maxDepth,
      },
      budget
    )
    this.#files = new FormFields(
      {
        convertEmptyStringsToNull: this.#config.convertEmptyStringsToNull === true,
        maxDepth: this.#config.maxDepth,
      },
      budget
    )
  }

  /**
   * Returns a boolean telling whether all streams have been
   * consumed along with all handlers execution
   */
  #isClosed(): boolean {
    return this.#form['flushing'] <= 0 && this.#pendingHandlers <= 0
  }

  /**
   * Removes array like expression from the part name to
   * find the handler
   */
  #getHandlerName(name: string): string {
    return name.replace(/\[\d*\]/, '')
  }

  /**
   * Validates and returns an error when upper limit is defined and
   * processed bytes is over the upper limit
   */
  #validateProcessedBytes(chunkLength: number) {
    if (!this.#upperLimit) {
      return
    }

    this.#processedBytes += chunkLength
    if (this.#processedBytes > this.#upperLimit) {
      return new Exception('request entity too large', {
        code: 'E_REQUEST_ENTITY_TOO_LARGE',
        status: 413,
      })
    }
  }

  /**
   * Consume a skipped file part while enforcing the request size limit.
   */
  #skipPart(part: MultipartStream) {
    part.on('error', (error) => {
      if (this.state === 'processing') {
        this.abort(error)
      }
    })
    part.on('data', (line) => {
      if (this.state !== 'processing') {
        return
      }

      const error = this.#validateProcessedBytes(line.length)
      if (error) {
        this.abort(error)
      }
    })
    part.resume()
  }

  /**
   * Handles a given part by invoking it's handler or
   * by resuming the part, if there is no defined
   * handler
   */
  async #handlePart(part: MultipartStream) {
    /**
     * Ignore queued parts once processing has been aborted so we never open
     * temporary files or invoke handlers for streams that will not end.
     */
    if (this.state !== 'processing') {
      part.on('error', () => {})
      part.resume()
      return
    }

    /**
     * Skip parts with empty name or empty filenames. The empty
     * filenames takes place when user doesn't upload a file
     * and empty name is more of a bad client scanerio.
     */
    if (!part.name || !part.filename) {
      this.#skipPart(part)
      return
    }

    const name = this.#getHandlerName(part.name)

    /**
     * Skip, if their is no handler to consume the part.
     */
    const handler = this.#handlers[name] || this.#handlers['*']
    if (!handler) {
      debug('skipping multipart part as there are no handlers "%s"', name)
      this.#skipPart(part)
      return
    }

    debug('processing multipart part "%s"', name)

    /**
     * Instantiate the part handler
     */
    const partHandler = new PartHandler(part, handler.options)
    partHandler.begin()

    /**
     * Track the file instance created by the part handler. The end user
     * must be able to access these files. Abort synchronously on rejection
     * so queued parts in the same chunk observe the aborted state immediately.
     */
    const collections = this.#featureFlags.mergeFieldsAndFiles
      ? [this.#files, this.#fields]
      : [this.#files]
    try {
      FormFields.addAll(collections, partHandler.file.fieldName, partHandler.file)
    } catch (error) {
      part.on('error', () => {})
      part.resume()
      this.abort(error)
      return
    }
    part.file = partHandler.file

    this.#pendingHandlers++
    try {
      try {
        const response = await handler.handler(part, async (line) => {
          if (this.state !== 'processing') {
            return
          }

          const lineLength = line.length

          /**
           * Keeping an eye on total bytes processed so far and shortcircuit
           * request when more than expected bytes have been received.
           */
          const error = this.#validateProcessedBytes(lineLength)
          if (error) {
            part.emit('error', error)
            this.abort(error)
            return
          }

          try {
            await partHandler.reportProgress(line, lineLength)
          } catch (err) {
            part.emit('error', err)
            this.abort(err)
          }
        })

        /**
         * Stream consumed successfully
         */
        await partHandler.reportSuccess(response || {})
      } catch (error) {
        /**
         * The stream handler reported an exception
         */
        await partHandler.reportError(error)
      }
    } finally {
      this.#pendingHandlers--
    }
  }

  /**
   * Record the fields inside multipart contract
   */
  #handleField(key: string, value: string) {
    if (this.state !== 'processing' || !key) {
      return
    }

    this.#fields.add(key, value)
  }

  /**
   * Processes the user config and computes the `upperLimit` value from
   * it.
   */
  #processConfig(config?: Partial<{ limit: string | number; maxFields: number }>) {
    this.#config = Object.assign(this.#config, config)

    /**
     * Getting bytes from the `config.fieldsLimit` option, which can
     * also be a string.
     */
    this.#maxFieldsSize =
      typeof this.#config!.fieldsLimit === 'string'
        ? bytes(this.#config.fieldsLimit)!
        : this.#config!.fieldsLimit

    /**
     * Getting bytes from the `config.limit` option, which can
     * also be a string
     */
    this.#upperLimit =
      typeof this.#config!.limit === 'string' ? bytes(this.#config!.limit)! : this.#config!.limit
  }

  /**
   * Mark the process as finished
   */
  #finish(newState: 'error' | 'success') {
    if (this.state === 'idle' || this.state === 'processing') {
      this.state = newState
      ;(this.#ctx.request as any)['__raw_files'] = this.#files.get()
      this.#ctx.request.setInitialBody(this.#fields.get())
    }
  }

  /**
   * Attach handler for a given file. To handle all files, you
   * can attach a wildcard handler.
   *
   * @example
   * ```ts
   * multipart.onFile('package', {}, async (stream) => {
   * })
   *
   * multipart.onFile('*', {}, async (stream) => {
   * })
   * ```
   */
  onFile(
    name: string,
    options: Partial<FileValidationOptions & { deferValidations: boolean }>,
    handler: PartHandlerType
  ): this {
    this.#handlers[name] = { handler, options }
    return this
  }

  /**
   * Abort request by emitting error
   */
  abort(error: any): void {
    if (this.#hasAborted) {
      return
    }

    this.#hasAborted = true
    this.#form.emit('error', error)
  }

  /**
   * Process the request by going all the file and field
   * streams.
   */
  process(config?: Partial<{ limit: string | number; maxFields: number }>): Promise<void> {
    return new Promise((resolve, reject) => {
      let processError: Error | undefined
      let isErrorRejectionScheduled = false

      const rejectWhenReady = () => {
        if (!processError || this.#pendingHandlers > 0) {
          return false
        }

        if (isErrorRejectionScheduled) {
          return true
        }

        isErrorRejectionScheduled = true
        process.nextTick(() => {
          const request = this.#ctx.request.request

          /**
           * Drain the rest of the request body before rejecting. Responding
           * while the client is still uploading closes the connection with
           * unread data, and the client receives ECONNRESET or EPIPE instead
           * of the response.
           */
          if (request.readable && !request.destroyed) {
            const onFinished = () => reject(processError)
            request.once('end', onFinished)
            request.once('error', onFinished)
            request.once('close', onFinished)
            request.resume()
            return
          }

          reject(processError)
        })
        return true
      }

      if (this.state !== 'idle') {
        reject(
          new Exception('multipart stream has already been consumed', {
            code: 'E_RUNTIME_EXCEPTION',
          })
        )
        return
      }

      this.state = 'processing'
      this.#processConfig(config)

      this.#form = new multiparty.Form({
        maxFields: this.#config!.maxFields,
        maxFieldsSize: this.#maxFieldsSize,
      })

      debug('processing multipart body')

      /**
       * Raise error when form encounters an
       * error
       */
      this.#form.on('error', (error: Error) => {
        if (processError) {
          return
        }
        this.#hasAborted = true
        this.#finish('error')

        if (error.message.match(/stream ended unexpectedly/)) {
          processError = new Exception('Invalid multipart request', {
            status: 400,
            code: 'E_INVALID_MULTIPART_REQUEST',
          })
        } else if (error.message.match(/maxFields [0-9]+ exceeded/)) {
          processError = new Exception('Fields length limit exceeded', {
            status: 413,
            code: 'E_REQUEST_ENTITY_TOO_LARGE',
          })
        } else if (error.message.match(/maxFieldsSize [0-9]+ exceeded/)) {
          processError = new Exception('Fields size in bytes exceeded', {
            status: 413,
            code: 'E_REQUEST_ENTITY_TOO_LARGE',
          })
        } else if (error.message.match(/maxHeaderSize [0-9]+ exceeded/)) {
          processError = new Exception('Part headers size in bytes exceeded', {
            status: 413,
            code: 'E_REQUEST_ENTITY_TOO_LARGE',
          })
        } else {
          processError = error
        }

        rejectWhenReady()
      })

      /**
       * Process each part at a time and also resolve the
       * promise when all parts are consumed and processed
       * by their handlers
       */
      this.#form.on('part', async (part: MultipartStream) => {
        try {
          await this.#handlePart(part)
        } catch (error) {
          part.on('error', () => {})
          part.resume()
          this.abort(error)
        }

        if (rejectWhenReady()) {
          return
        }

        /**
         * When a stream finishes before the handler, the close `event`
         * will not resolve the current Promise. So in that case, we
         * check and resolve from here
         */
        if (this.#isClosed()) {
          this.#finish('success')
          resolve()
        }
      })

      /**
       * Listen for fields
       */
      this.#form.on('field', (key: string, value: any) => {
        try {
          this.#handleField(key, value)
        } catch (error) {
          this.abort(error)
        }
      })

      /**
       * Resolve promise on close, when all internal
       * file handlers are done processing files
       */
      this.#form.on('close', () => {
        if (rejectWhenReady()) {
          return
        }

        if (this.#isClosed()) {
          this.#finish('success')
          resolve()
        }
      })

      this.#form.parse(this.#ctx.request.request)
    })
  }
}
