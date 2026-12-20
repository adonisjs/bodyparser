# @adonisjs/bodyparser

<br />

[![gh-workflow-image]][gh-workflow-url] [![npm-image]][npm-url] ![][typescript-image] [![license-image]][license-url]

## Introduction
This repo provides the BodyParser middleware to process AdonisJS HTTP request body. The middleware has parsers for **JSON**, **URLencoded form**, and **Multipart** content types.

## Official Documentation
The documentation is available on the [AdonisJS website](https://docs.adonisjs.com/guides/bodyparser-middleware)

Parsed JSON bodies have no nesting depth limit by default. Set `json.maxDepth` to limit nested objects and arrays, counting the root container as level 1:

```ts
defineConfig({
  json: {
    maxDepth: 100,
  },
})
```

The limit is checked after `safeParse` removes prototype-poisoning properties, so discarded subtrees do not count toward the limit. Deeper parsed bodies return HTTP 400, with or without string normalization and regardless of strict mode. Without a limit, deeply nested bodies may still exceed the stack limits of downstream operations.

Multipart field and file names are limited to 100 path segments by default. Both `user.name` and `user[name]` have two segments. Set `multipart.maxDepth` to use a different limit:

```ts
defineConfig({
  multipart: {
    maxDepth: 50,
  },
})
```

Names exceeding the limit return HTTP 413 with code `E_REQUEST_ENTITY_TOO_LARGE`. The setting must be a positive integer. Raising it substantially can allow the recursive request-body copy to exhaust the call stack.

Multipart array indices are limited to 100. Larger indices also return HTTP 413, preventing a short field name from creating a very large sparse array.

## Benchmarks
Run `npm run benchmark:json` to measure JSON parsing with string normalization enabled. See [benchmark methodology](benchmarks/README.md).

## Contributing
One of the primary goals of AdonisJS is to have a vibrant community of users and contributors who believes in the principles of the framework.

We encourage you to read the [contribution guide](https://github.com/adonisjs/.github/blob/main/docs/CONTRIBUTING.md) before contributing to the framework.

## Code of Conduct
In order to ensure that the AdonisJS community is welcoming to all, please review and abide by the [Code of Conduct](https://github.com/adonisjs/.github/blob/main/docs/CODE_OF_CONDUCT.md).

## License
AdonisJS Bodyparser is open-sourced software licensed under the [MIT license](LICENSE.md).

[gh-workflow-image]: https://img.shields.io/github/actions/workflow/status/adonisjs/bodyparser/checks.yml?style=for-the-badge
[gh-workflow-url]: https://github.com/adonisjs/bodyparser/actions/workflows/checks.yml "Github action"

[typescript-image]: https://img.shields.io/badge/Typescript-294E80.svg?style=for-the-badge&logo=typescript
[typescript-url]:  "typescript"

[npm-image]: https://img.shields.io/npm/v/@adonisjs/bodyparser/latest.svg?style=for-the-badge&logo=npm
[npm-url]: https://www.npmjs.com/package/@adonisjs/bodyparser/v/latest "npm"

[license-image]: https://img.shields.io/npm/l/@adonisjs/bodyparser?color=blueviolet&style=for-the-badge
[license-url]: LICENSE.md "license"
