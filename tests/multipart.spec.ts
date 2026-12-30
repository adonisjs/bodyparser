/*
 * @adonisjs/bodyparser
 *
 * (c) AdonisJS
 *
 * For the full copyright and license information, please view the LICENSE
 * file that was distributed with this source code.
 */

import { join } from 'node:path'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import supertest from 'supertest'
import { test } from '@japa/runner'
import { createServer } from 'node:http'
import { fileURLToPath } from 'node:url'
import { createWriteStream } from 'node:fs'
import { once } from 'node:events'
import string from '@poppinss/utils/string'
import { ensureDir, pathExists } from 'fs-extra'
import fileGenerator from '@poppinss/file-generator'
import {
  RequestFactory,
  ResponseFactory,
  HttpContextFactory,
} from '@adonisjs/http-server/factories'
import { Multipart } from '../src/multipart/main.ts'
import { MultipartFile } from '../src/multipart/file.ts'
import { streamFile } from '../src/multipart/stream_file.ts'
import {
  sleep,
  xlsFilePath,
  largePdfFile,
  xlsxFilePath,
  packageFilePath,
  packageFileSize,
  unicornFilePath,
  unicornNoExtFilePath,
  unicornUppercaseFilePath,
} from './helpers.ts'
import { prepareMultipartConfig } from '../src/parsers/multipart.ts'

const BASE_URL = new URL('./tmp/', import.meta.url)
const BASE_PATH = fileURLToPath(BASE_URL)

test.group('Multipart', () => {
  for (const parts of ['fields', 'files', 'field-file', 'file-field']) {
    test(`share the allocation budget across multipart ${parts}`, async ({ assert }) => {
      const observations: Array<{ files: string[]; handlerCalls: number }> = []
      const server = createServer(async (req, res) => {
        const request = new RequestFactory().merge({ req, res }).create()
        const response = new ResponseFactory().merge({ req, res }).create()
        const ctx = new HttpContextFactory().merge({ request, response }).create()
        const multipart = new Multipart(ctx, { maxFieldUnits: 24 })
        let handlerCalls = 0
        multipart.onFile('*', {}, async (part, report) => {
          handlerCalls++
          for await (const chunk of part) {
            await report(chunk)
          }
        })
        try {
          await multipart.process()
          observations.push({
            files: Object.keys((ctx.request as any)['__raw_files'] || {}),
            handlerCalls,
          })
          res.writeHead(200).end('parsed')
        } catch (error) {
          observations.push({
            files: Object.keys((ctx.request as any)['__raw_files'] || {}),
            handlerCalls,
          })
          const exception = error as { status?: number; code?: string }
          res.writeHead(exception.status || 500).end(exception.code)
        }
      })

      // Every name respects the existing index and depth limits.
      const request = supertest(server).post('/')
      if (parts === 'fields') {
        request.field('a[3][3]', 'x').field('b[3][3]', 'x').field('c[3][3]', 'x')
      } else if (parts === 'files') {
        request.attach('a[3][3]', Buffer.from('x'), 'a.txt')
        request.attach('b[3][3]', Buffer.from('x'), 'b.txt')
      } else if (parts === 'field-file') {
        request.field('a[3][3]', 'x').attach('b[3][3]', Buffer.from('x'), 'b.txt')
      } else {
        request.attach('a[3][3]', Buffer.from('x'), 'a.txt').field('b[3][3]', 'x')
      }
      await request.expect(413, 'E_REQUEST_ENTITY_TOO_LARGE')
      if (parts === 'field-file') {
        assert.deepEqual(observations[0], { files: [], handlerCalls: 0 })
      }
      // A fresh request has its own budget, including both copies of file names.
      await supertest(server)
        .post('/')
        .attach('a[3][3]', Buffer.from('x'), 'a.txt')
        .expect(200, 'parsed')
      assert.deepEqual(observations[1], { files: ['a'], handlerCalls: 1 })
    })
  }

  test('reject file targeting an existing array length without leaving it in raw files', async ({
    assert,
  }) => {
    const observations: Array<{ files: string[]; handlerCalls: number }> = []
    const server = createServer(async (req, res) => {
      const request = new RequestFactory().merge({ req, res }).create()
      const response = new ResponseFactory().merge({ req, res }).create()
      const ctx = new HttpContextFactory().merge({ request, response }).create()
      const multipart = new Multipart(ctx)
      let handlerCalls = 0
      multipart.onFile('*', {}, async (part, report) => {
        handlerCalls++
        for await (const chunk of part) {
          await report(chunk)
        }
      })
      try {
        await multipart.process()
        observations.push({
          files: Object.keys((ctx.request as any)['__raw_files'] || {}),
          handlerCalls,
        })
        res.writeHead(200).end('parsed')
      } catch (error) {
        observations.push({
          files: Object.keys((ctx.request as any)['__raw_files'] || {}),
          handlerCalls,
        })
        const exception = error as { status?: number; code?: string }
        res.writeHead(exception.status || 500).end(exception.code || 'ERROR')
      }
    })

    await supertest(server)
      .post('/')
      .field('a[0]', 'x')
      .attach('a[length]', Buffer.from('x'), 'a.txt')
      .expect(400, 'E_INVALID_MULTIPART_REQUEST')
    assert.deepEqual(observations[0], { files: [], handlerCalls: 0 })

    await supertest(server)
      .post('/')
      .field('a[0]', 'x')
      .attach('a[1]', Buffer.from('x'), 'a.txt')
      .expect(200, 'parsed')
    assert.deepEqual(observations[1], { files: ['a'], handlerCalls: 1 })
  })

  for (const variant of ['empty-filename', 'missing-name']) {
    test(`handle a malformed skipped file part (${variant}) without crashing`, async () => {
      await promisify(execFile)(
        process.execPath,
        [
          '--import=@poppinss/ts-exec',
          fileURLToPath(new URL('./fixtures/malformed_multipart.ts', import.meta.url)),
          variant,
        ],
        { timeout: 5_000 }
      )
    }).timeout(6_000)
  }

  test('keep the size error when the request fails during another upload', async ({ fs }) => {
    await ensureDir(fs.basePath)
    const server = createServer(async (req, res) => {
      const request = new RequestFactory().merge({ req, res }).create()
      const response = new ResponseFactory().merge({ req, res }).create()
      const ctx = new HttpContextFactory().merge({ request, response }).create()
      const multipart = new Multipart(ctx, { limit: 2 })

      // Keep the first handler open until both errors have reached the parser.
      multipart.onFile('first', { deferValidations: true }, async (part, report) => {
        await Promise.all([
          streamFile(part, join(fs.basePath, 'first.txt'), report),
          once(req, 'error'),
        ])
      })
      multipart.onFile('second', { deferValidations: true }, async (part, report) => {
        try {
          await streamFile(part, join(fs.basePath, 'second.txt'), report)
        } finally {
          req.emit('error', new Error('Request interrupted'))
        }
      })

      try {
        await multipart.process()
        res.writeHead(200).end('parsed')
      } catch (error) {
        const exception = error as { status?: number; code?: string }
        res.writeHead(exception.status || 500).end(exception.code)
      }
    })

    await supertest(server)
      .post('/')
      .attach('first', Buffer.from('a'), 'first.txt')
      .attach('second', Buffer.from('bc'), 'second.txt')
      .expect(413, 'E_REQUEST_ENTITY_TOO_LARGE')
  })

  test('count bytes from skipped empty-filename file parts', async () => {
    const server = createServer(async (req, res) => {
      const request = new RequestFactory().merge({ req, res }).create()
      const response = new ResponseFactory().merge({ req, res }).create()
      const ctx = new HttpContextFactory().merge({ request, response }).create()
      const multipart = new Multipart(ctx, { maxFields: 1000, limit: 2 })

      try {
        await multipart.process()
        res.writeHead(200).end('parsed')
      } catch (error) {
        const exception = error as { status?: number; code?: string }
        res.writeHead(exception.status || 500).end(exception.code)
      }
    })

    await supertest(server)
      .post('/')
      .set('Content-Type', 'multipart/form-data; boundary=foo')
      .send(
        [
          '--foo',
          'Content-Disposition: form-data; name="ignored"; filename=""',
          '',
          'hello',
          '--foo--',
          '',
        ].join('\r\n')
      )
      .expect(413, 'E_REQUEST_ENTITY_TOO_LARGE')
  })

  test('reject deep and oversized indexed part names without crashing the server', async () => {
    const server = createServer(async (req, res) => {
      const request = new RequestFactory().merge({ req, res }).create()
      const response = new ResponseFactory().merge({ req, res }).create()
      const ctx = new HttpContextFactory().merge({ request, response }).create()
      const multipart = new Multipart(ctx, { maxFields: 1000, limit: 8000 })
      multipart.onFile('*', {}, async () => {})

      try {
        await multipart.process()
        res.writeHead(200).end('parsed')
      } catch (error) {
        const exception = error as { status?: number; code?: string }
        res.writeHead(exception.status || 500).end(exception.code)
      }
    })

    await supertest(server)
      .post('/')
      .field('f' + '[a]'.repeat(2_000), 'x')
      .expect(413, 'E_REQUEST_ENTITY_TOO_LARGE')
    await supertest(server)
      .post('/')
      .attach('f' + '[a]'.repeat(2_000), Buffer.from('x'), 'x.txt')
      .expect(413, 'E_REQUEST_ENTITY_TOO_LARGE')
    await supertest(server)
      .post('/')
      .field('documents[4294967294]', 'x')
      .expect(413, 'E_REQUEST_ENTITY_TOO_LARGE')
    await supertest(server)
      .post('/')
      .attach('documents[4294967294]', Buffer.from('x'), 'x.txt')
      .expect(413, 'E_REQUEST_ENTITY_TOO_LARGE')
    await supertest(server).post('/').field('f[a]', 'x').expect(200, 'parsed')
  })

  test('process file by attaching handler on field name', async ({ assert }) => {
    let files: null | Record<string, MultipartFile | MultipartFile[]> = null

    const server = createServer(async (req, res) => {
      const request = new RequestFactory().merge({ req, res }).create()
      const response = new ResponseFactory().merge({ req, res }).create()
      const ctx = new HttpContextFactory().merge({ request, response }).create()
      const multipart = new Multipart(ctx, { maxFields: 1000, limit: 8000 })

      multipart.onFile('package', {}, (part, reporter) => {
        return new Promise((resolve, reject) => {
          part.on('data', (line) => {
            reporter(line)
          })
          part.on('error', reject)
          part.on('end', resolve)
        })
      })

      await multipart.process()
      files = ctx.request['__raw_files']
      res.end()
    })

    await supertest(server).post('/').attach('package', packageFilePath)
    assert.property(files, 'package')
    assert.isTrue(files!.package instanceof MultipartFile && files!.package.isValid)
    assert.equal(files!.package instanceof MultipartFile && files!.package.state, 'consumed')
    assert.equal(files!.package instanceof MultipartFile && files!.package.size, packageFileSize)
  })

  test('get file JSON representation', async ({ assert }) => {
    let files: null | Record<string, MultipartFile | MultipartFile[]> = null

    const server = createServer(async (req, res) => {
      const request = new RequestFactory().merge({ req, res }).create()
      const response = new ResponseFactory().merge({ req, res }).create()
      const ctx = new HttpContextFactory().merge({ request, response }).create()
      const multipart = new Multipart(ctx, { maxFields: 1000, limit: 8000 })

      multipart.onFile('package', {}, (part, reporter) => {
        return new Promise((resolve, reject) => {
          part.on('data', (line) => {
            reporter(line)
          })
          part.on('error', reject)
          part.on('end', resolve)
        })
      })

      await multipart.process()
      files = ctx.request['__raw_files']
      res.end()
    })

    await supertest(server).post('/').attach('package', packageFilePath)
    assert.property(files, 'package')

    const pkgFile = files!.package as MultipartFile
    assert.deepEqual(pkgFile.toJSON(), {
      clientName: 'package.json',
      errors: [],
      extname: 'json',
      fieldName: 'package',
      fileName: undefined,
      filePath: undefined,
      isValid: true,
      meta: {},
      size: packageFileSize,
      state: 'consumed',
      subtype: 'json',
      type: 'application',
      validated: true,
    })
  })

  test('raise error when file.move method is called without a tmp path', async ({ assert }) => {
    let files: null | Record<string, MultipartFile | MultipartFile[]> = null

    const server = createServer(async (req, res) => {
      const request = new RequestFactory().merge({ req, res }).create()
      const response = new ResponseFactory().merge({ req, res }).create()
      const ctx = new HttpContextFactory().merge({ request, response }).create()
      const multipart = new Multipart(ctx, { maxFields: 1000, limit: 8000 })

      multipart.onFile('package', {}, (part, reporter) => {
        return new Promise((resolve, reject) => {
          part.on('data', (line) => {
            reporter(line)
          })
          part.on('error', reject)
          part.on('end', resolve)
        })
      })

      await multipart.process()
      files = ctx.request['__raw_files']
      res.end()
    })

    await supertest(server).post('/').attach('package', packageFilePath)
    const pkgFile = files!.package as MultipartFile

    await assert.rejects(
      () => pkgFile.move(join(BASE_PATH, './')),
      'property "tmpPath" must be set on the file before moving it'
    )
  })

  test('error inside onFile handler should propogate to file errors', async ({ assert }) => {
    let files: null | Record<string, MultipartFile | MultipartFile[]> = null

    const server = createServer(async (req, res) => {
      const request = new RequestFactory().merge({ req, res }).create()
      const response = new ResponseFactory().merge({ req, res }).create()
      const ctx = new HttpContextFactory().merge({ request, response }).create()
      const multipart = new Multipart(ctx, { maxFields: 1000, limit: 8000 })

      multipart.onFile('package', {}, (part, reporter) => {
        return new Promise((_resolve, reject) => {
          part.on('data', (line) => {
            reporter(line)
          })
          part.on('error', reject)
          reject(Error('Cannot process'))
        })
      })

      await multipart.process()
      files = ctx.request['__raw_files'] || null
      res.end()
    })

    await supertest(server).post('/').attach('package', packageFilePath)
    assert.property(files, 'package')
    assert.isFalse(files!.package instanceof MultipartFile && files!.package.isValid)
    assert.equal(files!.package instanceof MultipartFile && files!.package.state, 'consumed')
    assert.deepEqual(files!.package instanceof MultipartFile && files!.package.errors, [
      {
        fieldName: 'package',
        clientName: 'package.json',
        message: 'Cannot process',
        type: 'fatal',
      },
    ])
  })

  test('wait for promise to return even when part has been streamed', async ({ assert }) => {
    let files: null | Record<string, MultipartFile | MultipartFile[]> = null
    const stack: string[] = []

    const server = createServer(async (req, res) => {
      const request = new RequestFactory().merge({ req, res }).create()
      const response = new ResponseFactory().merge({ req, res }).create()
      const ctx = new HttpContextFactory().merge({ request, response }).create()
      const multipart = new Multipart(ctx, { maxFields: 1000, limit: 8000 })

      multipart.onFile('package', {}, async (part, reporter) => {
        part.on('data', (line) => {
          reporter(line)
        })

        stack.push('before')
        part.resume()
        await sleep(100)
        stack.push('after')
      })

      await multipart.process()
      files = ctx.request['__raw_files']
      stack.push('ended')
      res.end()
    })

    await supertest(server).post('/').attach('package', packageFilePath)
    assert.deepEqual(stack, ['before', 'after', 'ended'])
    assert.property(files, 'package')
    assert.isTrue(files!.package instanceof MultipartFile && files!.package.isValid)
    assert.equal(files!.package instanceof MultipartFile && files!.package.state, 'consumed')
    assert.equal(files!.package instanceof MultipartFile && files!.package.size, packageFileSize)
  })

  test('work fine when stream is piped to a destination', async ({ assert, fs }) => {
    await ensureDir(fs.basePath)
    const SAMPLE_FILE_PATH = join(fs.basePath, './sample.json')

    let files: null | Record<string, MultipartFile | MultipartFile[]> = null

    const server = createServer(async (req, res) => {
      const request = new RequestFactory().merge({ req, res }).create()
      const response = new ResponseFactory().merge({ req, res }).create()
      const ctx = new HttpContextFactory().merge({ request, response }).create()
      const multipart = new Multipart(ctx, { maxFields: 1000, limit: 8000 })

      multipart.onFile('package', {}, (part, reporter) => {
        return new Promise<void>((resolve, reject) => {
          const writeStream = createWriteStream(SAMPLE_FILE_PATH)

          part.pause()
          part.on('data', (line) => {
            reporter(line)
          })

          part.on('error', reject)
          writeStream.on('error', reject)
          writeStream.on('finish', resolve)
          part.pipe(writeStream)
        })
      })

      await multipart.process()
      files = ctx.request['__raw_files']

      const hasFile = await pathExists(SAMPLE_FILE_PATH)
      res.end(String(hasFile))
    })

    const { text } = await supertest(server).post('/').attach('package', packageFilePath)

    assert.property(files, 'package')
    assert.isTrue(files!.package instanceof MultipartFile && files!.package.isValid)
    assert.equal(files!.package instanceof MultipartFile && files!.package.size, packageFileSize)
    assert.equal(files!.package instanceof MultipartFile && files!.package.state, 'consumed')
    assert.equal(text, 'true')
  })

  test('process array of files', async ({ assert }) => {
    const stack: string[] = []
    let files: null | Record<string, MultipartFile | MultipartFile[]> = null

    const server = createServer(async (req, res) => {
      const request = new RequestFactory().merge({ req, res }).create()
      const response = new ResponseFactory().merge({ req, res }).create()
      const ctx = new HttpContextFactory().merge({ request, response }).create()
      const multipart = new Multipart(ctx, { maxFields: 1000, limit: 8000 })

      multipart.onFile('package', {}, async (part, reporter) => {
        part.on('data', reporter)

        stack.push('before')
        part.resume()
        await sleep(100)
        stack.push('after')
      })

      await multipart.process()
      files = ctx.request['__raw_files']
      stack.push('ended')
      res.end()
    })

    await supertest(server).post('/').attach('package[]', packageFilePath)

    assert.deepEqual(stack, ['before', 'after', 'ended'])
    assert.property(files, 'package')
    assert.isTrue(Array.isArray(files!.package) && files!.package[0].isValid)
    assert.equal(Array.isArray(files!.package) && files!.package[0].state, 'consumed')
    assert.equal(Array.isArray(files!.package) && files!.package[0].size, packageFileSize)
  })

  test('work fine with indexed array of files', async ({ assert }) => {
    const stack: string[] = []

    let files: null | Record<string, MultipartFile | MultipartFile[]> = null
    const server = createServer(async (req, res) => {
      const request = new RequestFactory().merge({ req, res }).create()
      const response = new ResponseFactory().merge({ req, res }).create()
      const ctx = new HttpContextFactory().merge({ request, response }).create()
      const multipart = new Multipart(ctx, { maxFields: 1000, limit: 8000 })

      multipart.onFile('package', {}, async (part, reporter) => {
        part.on('data', reporter)

        stack.push('before')
        part.resume()
        await sleep(100)
        stack.push('after')
      })

      await multipart.process()
      files = ctx.request['__raw_files']
      stack.push('ended')
      res.end()
    })

    await supertest(server).post('/').attach('package[0]', packageFilePath)
    assert.deepEqual(stack, ['before', 'after', 'ended'])
    assert.property(files, 'package')
    assert.isTrue(Array.isArray(files!.package) && files!.package[0].isValid)
    assert.equal(Array.isArray(files!.package) && files!.package[0].state, 'consumed')
    assert.equal(Array.isArray(files!.package) && files!.package[0].size, packageFileSize)
  })

  test('pass file to wildcard handler when defined', async ({ assert }) => {
    const stack: string[] = []

    let files: null | Record<string, MultipartFile | MultipartFile[]> = null
    const server = createServer(async (req, res) => {
      const request = new RequestFactory().merge({ req, res }).create()
      const response = new ResponseFactory().merge({ req, res }).create()
      const ctx = new HttpContextFactory().merge({ request, response }).create()
      const multipart = new Multipart(ctx, { maxFields: 1000, limit: 8000 })

      multipart.onFile('*', {}, async (part, reporter) => {
        part.on('data', reporter)

        stack.push('before')
        part.resume()
        await sleep(100)
        stack.push('after')
      })

      await multipart.process()
      files = ctx.request['__raw_files']
      stack.push('ended')
      res.end()
    })

    await supertest(server).post('/').attach('package', packageFilePath)
    assert.deepEqual(stack, ['before', 'after', 'ended'])
    assert.property(files, 'package')
    assert.isTrue(files!.package instanceof MultipartFile && files!.package.isValid)
    assert.equal(files!.package instanceof MultipartFile && files!.package.state, 'consumed')
    assert.equal(files!.package instanceof MultipartFile && files!.package.size, packageFileSize)
  })

  test('pass files with Object prototype field names to wildcard handler', async ({ assert }) => {
    const receivedNames: string[] = []
    const server = createServer(async (req, res) => {
      const request = new RequestFactory().merge({ req, res }).create()
      const response = new ResponseFactory().merge({ req, res }).create()
      const ctx = new HttpContextFactory().merge({ request, response }).create()
      const multipart = new Multipart(ctx, { maxFields: 1000, limit: 8000 })

      multipart.onFile('*', {}, async (part) => {
        receivedNames.push(part.name)
        part.resume()
      })

      await multipart.process()
      res.end()
    })

    const fieldNames = [
      '__proto__',
      'constructor',
      'toString',
      'valueOf',
      'hasOwnProperty',
      'isPrototypeOf',
    ]

    for (const fieldName of fieldNames) {
      await supertest(server).post('/').attach(fieldName, Buffer.from('x'), 'a.txt')
    }

    assert.deepEqual(receivedNames, fieldNames)
  })

  test('collect fields automatically', async ({ assert }) => {
    const stack: string[] = []

    let fields: null | { [key: string]: any } = null
    let files: null | Record<string, MultipartFile | MultipartFile[]> = null

    const server = createServer(async (req, res) => {
      const request = new RequestFactory().merge({ req, res }).create()
      const response = new ResponseFactory().merge({ req, res }).create()
      const ctx = new HttpContextFactory().merge({ request, response }).create()
      const multipart = new Multipart(ctx, { maxFields: 1000, limit: 8000 })

      multipart.onFile('*', {}, (part, reporter) => {
        return new Promise((resolve, reject) => {
          part.on('data', reporter)
          part.on('error', reject)
          part.on('end', resolve)
          stack.push('file')
          part.resume()
        })
      })

      await multipart.process()
      files = ctx.request['__raw_files']
      fields = ctx.request.all()
      stack.push('ended')
      res.end()
    })

    await supertest(server).post('/').attach('package', packageFilePath).field('name', 'virk')

    assert.deepEqual(stack, ['file', 'ended'])
    assert.property(files, 'package')
    assert.isTrue(files!.package instanceof MultipartFile && files!.package.isValid)
    assert.equal(files!.package instanceof MultipartFile && files!.package.size, packageFileSize)
    assert.equal(files!.package instanceof MultipartFile && files!.package.state, 'consumed')
    assert.deepEqual(fields, { name: 'virk', ...files! })
  })

  test('FIELDS: raise error when process is invoked multiple times', async ({ assert }) => {
    const server = createServer(async (req, res) => {
      const request = new RequestFactory().merge({ req, res }).create()
      const response = new ResponseFactory().merge({ req, res }).create()
      const ctx = new HttpContextFactory().merge({ request, response }).create()
      const multipart = new Multipart(ctx, { maxFields: 1000, limit: 8000 })

      try {
        await multipart.process()
        await multipart.process()
        res.end()
      } catch (error: any) {
        res.writeHead(500)
        res.end(error.message)
      }
    })

    const { text } = await supertest(server).post('/').field('name', 'virk')

    assert.equal(text, 'multipart stream has already been consumed')
  })

  test('FIELDS: raise error when maxFields are crossed', async ({ assert }) => {
    const server = createServer(async (req, res) => {
      const request = new RequestFactory().merge({ req, res }).create()
      const response = new ResponseFactory().merge({ req, res }).create()
      const ctx = new HttpContextFactory().merge({ request, response }).create()
      const multipart = new Multipart(ctx, { maxFields: 1, limit: 8000 })

      try {
        await multipart.process()
        res.end()
      } catch (error: any) {
        res.writeHead(500)
        res.end(error.message)
      }
    })

    const { text } = await supertest(server).post('/').field('name', 'virk').field('age', '22')

    assert.equal(text, 'Fields length limit exceeded')
  })

  test('FIELDS: raise error when bytes limit is crossed', async ({ assert }) => {
    const server = createServer(async (req, res) => {
      const request = new RequestFactory().merge({ req, res }).create()
      const response = new ResponseFactory().merge({ req, res }).create()
      const ctx = new HttpContextFactory().merge({ request, response }).create()
      const multipart = new Multipart(ctx, { maxFields: 1000, fieldsLimit: 2 })

      try {
        await multipart.process()
        res.end()
      } catch (error: any) {
        res.writeHead(500)
        res.end(error.message)
      }
    })

    const { text } = await supertest(server).post('/').field('name', 'virk').field('age', '22')
    assert.equal(text, 'Fields size in bytes exceeded')
  })

  test('FIELDS: raise error when part headers size limit is crossed', async ({ assert }) => {
    const server = createServer(async (req, res) => {
      const request = new RequestFactory().merge({ req, res }).create()
      const response = new ResponseFactory().merge({ req, res }).create()
      const ctx = new HttpContextFactory().merge({ request, response }).create()
      const multipart = new Multipart(ctx, { maxFields: 1000, limit: 8000 })

      try {
        await multipart.process()
        res.end()
      } catch (error: any) {
        res.writeHead(error.status)
        res.end(`${error.code}: ${error.message}`)
      }
    })

    const { status, text } = await supertest(server)
      .post('/')
      .field('a'.repeat(20 * 1024), 'virk')

    assert.equal(status, 413)
    assert.equal(text, 'E_REQUEST_ENTITY_TOO_LARGE: Part headers size in bytes exceeded')
  })

  test('FILE: ignore file with malformed filename* encoding', async ({ assert }) => {
    const server = createServer(async (req, res) => {
      const request = new RequestFactory().merge({ req, res }).create()
      const response = new ResponseFactory().merge({ req, res }).create()
      const ctx = new HttpContextFactory().merge({ request, response }).create()
      const multipart = new Multipart(ctx, { maxFields: 1000, limit: 8000 })

      multipart.onFile('*', {}, async (part) => {
        part.resume()
      })

      try {
        await multipart.process()
        res.end(JSON.stringify(ctx.request['__raw_files']))
      } catch (error: any) {
        res.writeHead(500)
        res.end(error.message)
      }
    })

    const { status, text } = await supertest(server)
      .post('/')
      .set('Content-Type', 'multipart/form-data; boundary=foo')
      .send(
        [
          '--foo',
          `Content-Disposition: form-data; name="package"; filename*=utf-8''%FF`,
          '',
          'hello',
          '--foo--',
          '',
        ].join('\r\n')
      )

    assert.equal(status, 200)
    assert.equal(text, '{}')
  })

  test('disrupt file uploads error when total bytes limit is crossed', async ({ assert }) => {
    assert.plan(2)

    const server = createServer(async (req, res) => {
      const request = new RequestFactory().merge({ req, res }).create()
      const response = new ResponseFactory().merge({ req, res }).create()
      const ctx = new HttpContextFactory().merge({ request, response }).create()
      const multipart = new Multipart(ctx, { maxFields: 100, limit: 20 })

      multipart.onFile('package', {}, (part, report) => {
        return new Promise((resolve, reject) => {
          part.on('error', (error) => {
            assert.equal(error.message, 'request entity too large')
            reject(error)
          })

          part.on('data', report)
          part.on('end', resolve)
        })
      })

      try {
        await multipart.process()
        res.end()
      } catch (error: any) {
        res.writeHead(500)
        res.end(error.message)
      }
    })

    try {
      const { text } = await supertest(server)
        .post('/')
        .attach('package', packageFilePath)
        .field('name', 'virk')
        .field('age', '22')

      assert.equal(text, 'request entity too large')
    } catch (error: any) {
      assert.oneOf(error.code, ['ECONNABORTED', 'ECONNRESET'])
    }
  })

  test('disrupt skipped file parts when total bytes limit is crossed', async ({ assert }) => {
    const server = createServer(async (req, res) => {
      const request = new RequestFactory().merge({ req, res }).create()
      const response = new ResponseFactory().merge({ req, res }).create()
      const ctx = new HttpContextFactory().merge({ request, response }).create()
      const multipart = new Multipart(ctx, { maxFields: 100, limit: 20 })

      try {
        await multipart.process()
        res.end('OK')
      } catch (error: any) {
        res.writeHead(error.status)
        res.end(error.message)
      }
    })

    const { text } = await supertest(server)
      .post('/')
      .attach('unexpected', packageFilePath)
      .expect(413)

    assert.equal(text, 'request entity too large')
  })

  test('drain request body before rejecting when total bytes limit is crossed', async ({
    assert,
  }) => {
    let isRequestComplete: boolean | undefined

    const server = createServer(async (req, res) => {
      const request = new RequestFactory().merge({ req, res }).create()
      const response = new ResponseFactory().merge({ req, res }).create()
      const ctx = new HttpContextFactory().merge({ request, response }).create()
      const multipart = new Multipart(ctx, { maxFields: 100, limit: 20 })

      try {
        await multipart.process()
        res.end('OK')
      } catch (error: any) {
        isRequestComplete = req.complete
        res.writeHead(error.status)
        res.end(error.message)
      }
    })

    const { text } = await supertest(server)
      .post('/')
      .attach('unexpected', Buffer.alloc(5 * 1024 * 1024), 'unexpected.bin')
      .expect(413)

    assert.equal(text, 'request entity too large')
    assert.isTrue(isRequestComplete)
  })

  test('drain request body before rejecting when part headers size limit is crossed', async ({
    assert,
  }) => {
    let isRequestComplete: boolean | undefined

    const server = createServer(async (req, res) => {
      const request = new RequestFactory().merge({ req, res }).create()
      const response = new ResponseFactory().merge({ req, res }).create()
      const ctx = new HttpContextFactory().merge({ request, response }).create()
      const multipart = new Multipart(ctx, { maxFields: 1000 })

      try {
        await multipart.process()
        res.end('OK')
      } catch (error: any) {
        isRequestComplete = req.complete
        res.writeHead(error.status)
        res.end(error.message)
      }
    })

    const { text } = await supertest(server)
      .post('/')
      .field('a'.repeat(20 * 1024), 'virk')
      .attach('package', Buffer.alloc(5 * 1024 * 1024), 'package.bin')
      .expect(413)

    assert.equal(text, 'Part headers size in bytes exceeded')
    assert.isTrue(isRequestComplete)
  })

  test('disrupt part streaming when validation fails', async ({ assert }) => {
    assert.plan(5)

    let files: null | Record<string, MultipartFile | MultipartFile[]> = null
    const server = createServer(async (req, res) => {
      const request = new RequestFactory().merge({ req, res }).create()
      const response = new ResponseFactory().merge({ req, res }).create()
      const ctx = new HttpContextFactory().merge({ request, response }).create()
      const multipart = new Multipart(ctx, { maxFields: 1000, limit: 8000 })

      multipart.onFile(
        '*',
        {
          size: 10,
        },
        (part, reporter) => {
          return new Promise((resolve, reject) => {
            part.on('error', (error: any) => {
              assert.equal(error.code, 'E_STREAM_VALIDATION_FAILURE')
              reject(error)
            })
            part.on('end', resolve)
            part.on('data', reporter)
          })
        }
      )

      await multipart.process()
      files = ctx.request['__raw_files'] || null
      res.end()
    })

    await supertest(server).post('/').attach('package', packageFilePath)

    assert.property(files, 'package')
    assert.isFalse(files!.package instanceof MultipartFile && files!.package.isValid)
    assert.equal(files!.package instanceof MultipartFile && files!.package.state, 'consumed')
    assert.deepEqual(files!.package instanceof MultipartFile && files!.package.errors, [
      {
        type: 'size',
        clientName: 'package.json',
        fieldName: 'package',
        message: 'File size should be less than 10B',
      },
    ])
  })

  test('validate stream only once', async ({ assert }) => {
    assert.plan(5)

    let files: null | Record<string, MultipartFile | MultipartFile[]> = null
    const server = createServer(async (req, res) => {
      const request = new RequestFactory().merge({ req, res }).create()
      const response = new ResponseFactory().merge({ req, res }).create()
      const ctx = new HttpContextFactory().merge({ request, response }).create()
      const multipart = new Multipart(ctx, { maxFields: 1000 })

      multipart.onFile('*', { size: 10 }, (part, reporter) => {
        return new Promise((resolve, reject) => {
          part.on('error', (error: any) => {
            assert.equal(error.code, 'E_STREAM_VALIDATION_FAILURE')
            reject(error)
          })

          part.on('end', resolve)
          part.on('data', reporter)
        })
      })

      await multipart.process()
      files = ctx.request['__raw_files'] || null
      res.end()
    })

    await supertest(server).post('/').attach('profile', unicornFilePath)

    assert.property(files, 'profile')
    assert.isFalse(files!.profile instanceof MultipartFile && files!.profile.isValid)
    assert.equal(files!.profile instanceof MultipartFile && files!.profile.state, 'consumed')
    assert.deepEqual(files!.profile instanceof MultipartFile && files!.profile.errors, [
      {
        type: 'size',
        clientName: 'unicorn.png',
        fieldName: 'profile',
        message: 'File size should be less than 10B',
      },
    ])
  })

  test('report extension validation errors', async ({ assert }) => {
    assert.plan(4)

    let files: null | Record<string, MultipartFile | MultipartFile[]> = null
    const server = createServer(async (req, res) => {
      const request = new RequestFactory().merge({ req, res }).create()
      const response = new ResponseFactory().merge({ req, res }).create()
      const ctx = new HttpContextFactory().merge({ request, response }).create()
      const multipart = new Multipart(ctx, { maxFields: 1000, limit: 8000 })

      multipart.onFile(
        '*',
        {
          extnames: ['jpg'],
        },
        (part, reporter) => {
          return new Promise((resolve, reject) => {
            part.on('error', reject)
            part.on('end', resolve)
            part.on('data', reporter)
          })
        }
      )

      await multipart.process()
      files = ctx.request['__raw_files'] || null
      res.end()
    })

    await supertest(server).post('/').attach('package', packageFilePath)

    assert.property(files, 'package')
    assert.isFalse(files!.package instanceof MultipartFile && files!.package.isValid)
    assert.equal(files!.package instanceof MultipartFile && files!.package.state, 'consumed')
    assert.deepEqual(files!.package instanceof MultipartFile && files!.package.errors, [
      {
        type: 'extname',
        clientName: 'package.json',
        fieldName: 'package',
        message: 'Invalid file extension json. Only jpg is allowed',
      },
    ])
  })

  test('does not report extension validation errors when file extension is uppercase', async ({
    assert,
  }) => {
    let files: null | Record<string, MultipartFile | MultipartFile[]> = null
    const server = createServer(async (req, res) => {
      const request = new RequestFactory().merge({ req, res }).create()
      const response = new ResponseFactory().merge({ req, res }).create()
      const ctx = new HttpContextFactory().merge({ request, response }).create()
      const multipart = new Multipart(ctx, { maxFields: 1000, limit: 100_000 })

      multipart.onFile(
        '*',
        {
          extnames: ['png'],
        },
        (part, reporter) => {
          return new Promise((resolve, reject) => {
            part.on('error', reject)
            part.on('end', resolve)
            part.on('data', reporter)
          })
        }
      )

      await multipart.process()
      files = ctx.request['__raw_files'] || null
      res.end()
    })

    await supertest(server).post('/').attach('image', unicornUppercaseFilePath)

    assert.property(files, 'image')
    assert.isTrue(files!.image instanceof MultipartFile && files!.image.isValid)
    assert.equal(files!.image instanceof MultipartFile && files!.image.state, 'consumed')
  })

  test('do not run validations when deferValidations is set to true', async ({ assert }) => {
    let files: null | Record<string, MultipartFile | MultipartFile[]> = null
    const server = createServer(async (req, res) => {
      const request = new RequestFactory().merge({ req, res }).create()
      const response = new ResponseFactory().merge({ req, res }).create()
      const ctx = new HttpContextFactory().merge({ request, response }).create()
      const multipart = new Multipart(ctx, { maxFields: 1000, limit: 8000 })

      multipart.onFile(
        '*',
        {
          size: 10,
          deferValidations: true,
        },
        (part, reporter) => {
          return new Promise((resolve, reject) => {
            part.on('data', reporter)
            part.on('end', resolve)
            part.on('error', reject)
          })
        }
      )

      await multipart.process()
      files = ctx.request['__raw_files'] || null
      res.end()
    })

    await supertest(server).post('/').attach('package', packageFilePath)

    assert.property(files, 'package')
    assert.isTrue(files!.package instanceof MultipartFile && files!.package.isValid)
    assert.isFalse(files!.package instanceof MultipartFile && files!.package.validated)
    assert.equal(files!.package instanceof MultipartFile && files!.package.state, 'consumed')
    assert.equal(files!.package instanceof MultipartFile && files!.package.extname, 'json')
    assert.deepEqual(files!.package instanceof MultipartFile && files!.package.errors, [])
  })

  test('work fine when stream is errored without reading', async ({ assert }) => {
    let files: null | Record<string, MultipartFile | MultipartFile[]> = null
    const server = createServer(async (req, res) => {
      const request = new RequestFactory().merge({ req, res }).create()
      const response = new ResponseFactory().merge({ req, res }).create()
      const ctx = new HttpContextFactory().merge({ request, response }).create()
      const multipart = new Multipart(ctx, { maxFields: 1000, limit: 8000 })

      multipart.onFile('package', {}, (part) => {
        return new Promise((resolve) => {
          part.on('error', () => {
            /**
             * Node.js doesn't emit the "close" event when stream is not flowing
             */
            part.emit('close')

            /**
             * We resolve, to reproduce the above defined behavior. If we reject
             * the promise, then the part handler will emit "end" instead
             */
            resolve()
          })

          part.on('end', () => {
            resolve()
          })

          part.emit('error', new Error('abort'))
        })
      })

      await multipart.process()
      files = ctx.request['__raw_files']
      res.end()
    })

    await supertest(server).post('/').attach('package', packageFilePath)
    assert.property(files, 'package')
    assert.isTrue(files!.package instanceof MultipartFile && files!.package.isValid)
    assert.equal(files!.package instanceof MultipartFile && files!.package.size, 0)
    assert.equal(files!.package instanceof MultipartFile && files!.package.state, 'consumed')
  })

  test('end request when abort is called without ending the part', async ({ assert }) => {
    let files: null | Record<string, MultipartFile | MultipartFile[]> = null
    const server = createServer(async (req, res) => {
      const request = new RequestFactory().merge({ req, res }).create()
      const response = new ResponseFactory().merge({ req, res }).create()
      const ctx = new HttpContextFactory().merge({ request, response }).create()
      const multipart = new Multipart(ctx, { maxFields: 1000, limit: 8000 })

      multipart.onFile('package', {}, (part) => {
        return new Promise((resolve) => {
          part.on('error', (error) => {
            setTimeout(() => multipart.abort(error))

            /**
             * We resolve, to reproduce the above defined behavior. If we reject
             * the promise, then the part handler will emit "end" instead
             */
            resolve()
          })

          part.on('end', () => {
            resolve()
          })

          part.emit('error', new Error('abort'))
        })
      })

      try {
        await multipart.process()
      } catch {}

      files = ctx.request['__raw_files']
      res.end()
    })

    await supertest(server).post('/').attach('package', packageFilePath)
    assert.property(files, 'package')
    assert.isTrue(files!.package instanceof MultipartFile && files!.package.isValid)
    assert.equal(files!.package instanceof MultipartFile && files!.package.size, 0)
    assert.equal(files!.package instanceof MultipartFile && files!.package.state, 'consumed')
  }).retry(3)

  test('report extension validation errors when unable to detect extension till completion', async ({
    assert,
  }) => {
    assert.plan(4)

    let files: null | Record<string, MultipartFile | MultipartFile[]> = null
    const server = createServer(async (req, res) => {
      const request = new RequestFactory().merge({ req, res }).create()
      const response = new ResponseFactory().merge({ req, res }).create()
      const ctx = new HttpContextFactory().merge({ request, response }).create()
      const multipart = new Multipart(ctx, { maxFields: 1000, limit: 8000 })

      multipart.onFile(
        '*',
        {
          extnames: ['jpg'],
        },
        (part, reporter) => {
          return new Promise((resolve, reject) => {
            part.on('error', reject)
            part.on('end', resolve)
            part.on('data', reporter)
          })
        }
      )

      await multipart.process()
      files = ctx.request['__raw_files'] || null
      res.end()
    })

    await supertest(server).post('/').attach('package', packageFilePath)

    assert.property(files, 'package')
    assert.isFalse(files!.package instanceof MultipartFile && files!.package.isValid)
    assert.equal(files!.package instanceof MultipartFile && files!.package.state, 'consumed')
    assert.deepEqual(files!.package instanceof MultipartFile && files!.package.errors, [
      {
        type: 'extname',
        clientName: 'package.json',
        fieldName: 'package',
        message: 'Invalid file extension json. Only jpg is allowed',
      },
    ])
  })

  test('correctly retrieve file extension from magic number', async ({ assert }) => {
    let files: null | Record<string, MultipartFile | MultipartFile[]> = null
    const server = createServer(async (req, res) => {
      const request = new RequestFactory().merge({ req, res }).create()
      const response = new ResponseFactory().merge({ req, res }).create()
      const ctx = new HttpContextFactory().merge({ request, response }).create()
      const multipart = new Multipart(ctx, { maxFields: 1000 })

      multipart.onFile('*', {}, (part, reporter) => {
        return new Promise((resolve, reject) => {
          part.on('error', reject)
          part.on('end', resolve)
          part.on('data', reporter)
        })
      })

      await multipart.process()
      files = ctx.request['__raw_files'] || null
      res.end()
    })

    await supertest(server).post('/').attach('picture', unicornNoExtFilePath, {
      contentType: 'image/png',
    })

    assert.property(files, 'picture')
    assert.instanceOf(files!.picture, MultipartFile)

    const picture = files!.picture as MultipartFile
    assert.isTrue(picture.isValid)
    assert.equal(picture.state, 'consumed')
    assert.equal(picture.extname, 'png')
    assert.lengthOf(picture.errors, 0)
  })

  test('validate xlsx extension', async ({ assert }) => {
    let files: null | Record<string, MultipartFile | MultipartFile[]> = null
    const server = createServer(async (req, res) => {
      const request = new RequestFactory().merge({ req, res }).create()
      const response = new ResponseFactory().merge({ req, res }).create()
      const ctx = new HttpContextFactory().merge({ request, response }).create()
      const multipart = new Multipart(ctx, { maxFields: 1000, limit: 8000 })

      multipart.onFile(
        '*',
        {
          extnames: ['xlsx'],
        },
        (part, reporter) => {
          return new Promise((resolve, reject) => {
            part.on('error', reject)
            part.on('end', resolve)
            part.on('data', reporter)
          })
        }
      )

      await multipart.process()
      files = ctx.request['__raw_files'] || null
      res.end()
    })

    await supertest(server).post('/').attach('report', xlsxFilePath)

    assert.property(files, 'report')
    assert.instanceOf(files!.report, MultipartFile)

    const report = files!.report as MultipartFile

    assert.isTrue(report.isValid)
    assert.equal(report.state, 'consumed')
    assert.equal(report.extname, 'xlsx')
    assert.lengthOf(report.errors, 0)
  })

  test('validate xls extension', async ({ assert }) => {
    let files: null | Record<string, MultipartFile | MultipartFile[]> = null
    const server = createServer(async (req, res) => {
      const request = new RequestFactory().merge({ req, res }).create()
      const response = new ResponseFactory().merge({ req, res }).create()
      const ctx = new HttpContextFactory().merge({ request, response }).create()
      const multipart = new Multipart(ctx, { maxFields: 1000, limit: 10000 })

      multipart.onFile(
        '*',
        {
          extnames: ['xls'],
        },
        (part, reporter) => {
          return new Promise((resolve, reject) => {
            part.on('error', reject)
            part.on('end', resolve)
            part.on('data', reporter)
          })
        }
      )

      try {
        await multipart.process()
      } catch (error: any) {
        console.log(error)
      }
      files = ctx.request['__raw_files'] || null
      res.end()
    })

    await supertest(server).post('/').attach('report', xlsFilePath)

    assert.property(files, 'report')
    assert.instanceOf(files!.report, MultipartFile)

    const report = files!.report as MultipartFile

    assert.isTrue(report.isValid)
    assert.equal(report.state, 'consumed')
    assert.equal(report.extname, 'xls')
    assert.lengthOf(report.errors, 0)
  })

  test('validates uppercase extension', async ({ assert }) => {
    let files: null | Record<string, MultipartFile | MultipartFile[]> = null
    const server = createServer(async (req, res) => {
      const request = new RequestFactory().merge({ req, res }).create()
      const response = new ResponseFactory().merge({ req, res }).create()
      const ctx = new HttpContextFactory().merge({ request, response }).create()
      const multipart = new Multipart(ctx, { maxFields: 1000, limit: 100_000 })

      multipart.onFile(
        '*',
        {
          extnames: ['png'],
        },
        (part, reporter) => {
          return new Promise((resolve, reject) => {
            part.on('error', reject)
            part.on('end', resolve)
            part.on('data', reporter)
          })
        }
      )

      try {
        await multipart.process()
      } catch (error: any) {
        console.log(error)
      }
      files = ctx.request['__raw_files'] || null
      res.end()
    })

    await supertest(server).post('/').attach('image', unicornUppercaseFilePath)

    assert.property(files, 'image')
    assert.instanceOf(files!.image, MultipartFile)

    const image = files!.image as MultipartFile

    assert.isTrue(image.isValid)
    assert.equal(image.state, 'consumed')
    assert.equal(image.extname, 'png')
    assert.lengthOf(image.errors, 0)
  })

  test('process medium sized files', async ({ assert }) => {
    let files: null | Record<string, MultipartFile | MultipartFile[]> = null

    const server = createServer(async (req, res) => {
      const request = new RequestFactory().merge({ req, res }).create()
      const response = new ResponseFactory().merge({ req, res }).create()
      const ctx = new HttpContextFactory().merge({ request, response }).create()
      const multipart = new Multipart(
        ctx,
        prepareMultipartConfig({ maxFields: 1000, limit: '20 mb' })
      )

      multipart.onFile('report', {}, (part, reporter) => {
        return new Promise((resolve, reject) => {
          part.on('data', (line) => {
            reporter(line)
          })
          part.on('error', reject)
          part.on('end', resolve)
        })
      })

      await multipart.process()
      files = ctx.request['__raw_files']
      res.end()
    })

    await supertest(server).post('/').attach('report', largePdfFile)
    assert.property(files, 'report')

    const report = files!.report as MultipartFile

    assert.isTrue(report.isValid)
    assert.equal(report.state, 'consumed')
    assert.isAbove(report.size, string.bytes.parse('10mb')!)
  })

  test('process large xlsx file', async ({ assert }) => {
    let files: null | Record<string, MultipartFile | MultipartFile[]> = null
    const server = createServer(async (req, res) => {
      const request = new RequestFactory().merge({ req, res }).create()
      const response = new ResponseFactory().merge({ req, res }).create()
      const ctx = new HttpContextFactory().merge({ request, response }).create()
      const multipart = new Multipart(
        ctx,
        prepareMultipartConfig({ maxFields: 1000, limit: '10 mb' })
      )

      multipart.onFile(
        '*',
        {
          extnames: ['xlsx'],
        },
        (part, reporter) => {
          return new Promise((resolve, reject) => {
            part.on('error', reject)
            part.on('end', resolve)
            part.on('data', reporter)
          })
        }
      )

      try {
        await multipart.process()
      } catch (error: any) {
        console.log(error)
      }
      files = ctx.request['__raw_files'] || null
      res.end()
    })

    const xlsFile = await fileGenerator.generateXlsx('8 mb')
    await supertest(server).post('/').attach('report', xlsFile.contents, {
      filename: xlsFile.name,
      contentType: xlsFile.mime,
    })

    assert.property(files, 'report')
    assert.instanceOf(files!.report, MultipartFile)

    const report = files!.report as MultipartFile

    assert.isTrue(report.isValid)
    assert.equal(report.state, 'consumed')
    assert.equal(report.extname, 'xlsx')
    assert.lengthOf(report.errors, 0)
  })

  test('should not buffer entire file when magic number detection fails', async ({
    assert,
    fs,
  }) => {
    let files: null | Record<string, MultipartFile | MultipartFile[]> = null

    /**
     * Create a fake .png file filled with random data that
     * won't match any magic number signature.
     */
    const fakeContent = Buffer.alloc(8192, 0x41)
    await fs.create('fake.png', fakeContent.toString())

    const server = createServer(async (req, res) => {
      const request = new RequestFactory().merge({ req, res }).create()
      const response = new ResponseFactory().merge({ req, res }).create()
      const ctx = new HttpContextFactory().merge({ request, response }).create()
      const multipart = new Multipart(ctx, { maxFields: 1000, limit: 16000 })

      multipart.onFile('file', {}, (part, reporter) => {
        return new Promise((resolve, reject) => {
          part.on('data', (line) => {
            reporter(line)
          })
          part.on('error', reject)
          part.on('end', resolve)
        })
      })

      await multipart.process()
      files = ctx.request['__raw_files']
      res.end()
    })

    await supertest(server)
      .post('/')
      .attach('file', fs.basePath + '/fake.png')

    assert.property(files, 'file')

    const file = files!.file as MultipartFile
    assert.equal(file.state, 'consumed')
    assert.equal(file.extname, 'png')
  })

  test('merge fields and files together', async ({ assert }) => {
    const stack: string[] = []

    let body: null | Record<
      string,
      {
        name: string
        json_file: MultipartFile
      }[]
    > = null
    let files: null | Record<
      string,
      {
        json_file: MultipartFile
      }[]
    > = null

    const server = createServer(async (req, res) => {
      const request = new RequestFactory().merge({ req, res }).create()
      const response = new ResponseFactory().merge({ req, res }).create()
      const ctx = new HttpContextFactory().merge({ request, response }).create()
      const multipart = new Multipart(ctx, { maxFields: 1000, limit: 8000 }, {})

      multipart.onFile('*', {}, async (part, reporter) => {
        part.on('data', reporter)

        stack.push('before')
        part.resume()
        await sleep(100)
        stack.push('after')
      })

      await multipart.process()
      body = ctx.request.all()
      files = ctx.request['__raw_files'] as any
      stack.push('ended')
      res.end()
    })

    await supertest(server)
      .post('/')
      .attach('packages[0].json_file', packageFilePath)
      .field('packages[0].name', '@adonisjs/bodyparser')
    assert.deepEqual(stack, ['before', 'after', 'ended'])

    assert.isArray(body!.packages)
    assert.equal(body!.packages[0].name, '@adonisjs/bodyparser')
    assert.isTrue(body!.packages[0].json_file.isValid)
    assert.equal(body!.packages[0].json_file.state, 'consumed')
    assert.equal(body!.packages[0].json_file.size, packageFileSize)

    assert.isArray(files!.packages)
    assert.notProperty(files!.packages[0], 'name')
    assert.isTrue(files!.packages[0].json_file.isValid)
    assert.equal(files!.packages[0].json_file.state, 'consumed')
    assert.equal(files!.packages[0].json_file.size, packageFileSize)
  })
})
