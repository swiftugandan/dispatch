import babelParser from '@babel/eslint-parser';
import js from '@eslint/js';
import reactHooks from 'eslint-plugin-react-hooks';
import globals from 'globals';

const NODE_IO_PATTERNS = [
  'fs',
  'fs/*',
  'http',
  'https',
  'net',
  'tls',
  'dns',
  'child_process',
  'crypto',
  'os',
  'path',
  'url',
  'zlib',
  'node:*',
];

export default [
  {
    ignores: [
      '**/dist/**/*',
      '**/node_modules/**/*',
      '.aistudio/**/*',
      'playwright-report/**/*',
      'test-results/**/*',
    ],
  },
  // Base TypeScript & React Hooks linting (ESLint 10 + TypeScript 7.0)
  {
    files: [
      'server.ts',
      'packages/*/src/**/*.ts',
      'apps/*/src/**/*.{ts,tsx}',
      'tests/**/*.ts',
      'playwright.config.ts',
    ],
    languageOptions: {
      parser: babelParser,
      parserOptions: {
        requireConfigFile: false,
        babelOptions: {
          babelrc: false,
          configFile: false,
          parserOpts: {
            plugins: ['typescript', 'jsx'],
          },
        },
      },
      ecmaVersion: 'latest',
      sourceType: 'module',
      globals: {
        ...globals.browser,
        ...globals.node,
      },
    },
    plugins: {
      'react-hooks': reactHooks,
    },
    rules: {
      ...js.configs.recommended.rules,
      'no-undef': 'off',
      'no-unused-vars': 'off',
      'no-redeclare': 'off',
      'no-empty': ['error', { allowEmptyCatch: true }],
      'no-constant-condition': ['error', { checkLoops: false }],
      'react-hooks/rules-of-hooks': 'error',
      'react-hooks/exhaustive-deps': 'warn',
    },
  },

  // --- Architectural Module Boundary Enforcement ---

  // 1. @dispatch/contracts MUST stay pure (zero backend/Node/IO dependencies)
  {
    files: ['packages/contracts/src/**/*.ts'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          patterns: [
            {
              group: [
                '@dispatch/*',
                'express',
                'drizzle-orm',
                'drizzle-orm/*',
                'pg',
                'ioredis',
                '@aws-sdk/*',
                '@temporalio/*',
                'libfx',
                'libfx/*',
                'pino',
                'prom-client',
                '@opentelemetry/*',
                ...NODE_IO_PATTERNS,
              ],
              message:
                'packages/contracts must remain pure domain types, formatters, and Zod schemas with zero I/O or runtime dependencies.',
            },
          ],
        },
      ],
    },
  },

  // 2. @dispatch/workflows deterministic runtime MUST have zero Node/IO/DB/runtime imports
  {
    files: ['packages/workflows/src/**/*.ts'],
    ignores: ['packages/workflows/src/bundle.ts'],
    rules: {
      'no-restricted-globals': [
        'error',
        { name: 'fetch', message: 'Temporal workflows must not perform network I/O directly.' },
        { name: 'process', message: 'Temporal workflows must not read process state.' },
      ],
      'no-restricted-imports': [
        'error',
        {
          patterns: [
            {
              group: [
                '@dispatch/platform',
                '@dispatch/db',
                '@dispatch/runtime',
                '@dispatch/api',
                '@dispatch/worker',
                'express',
                'drizzle-orm',
                'drizzle-orm/*',
                'pg',
                'ioredis',
                '@aws-sdk/*',
                'libfx',
                'libfx/*',
                'pino',
                'prom-client',
                '@opentelemetry/*',
                ...NODE_IO_PATTERNS,
              ],
              message:
                'Temporal workflow code must be deterministic and may only import @dispatch/contracts and @temporalio/workflow.',
            },
          ],
        },
      ],
    },
  },

  // 3. @dispatch/platform MUST NOT import db, runtime, workflows, or apps
  {
    files: ['packages/platform/src/**/*.ts'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          patterns: [
            {
              group: [
                '@dispatch/db',
                '@dispatch/runtime',
                '@dispatch/workflows',
                '@dispatch/api',
                '@dispatch/worker',
                'express',
                'drizzle-orm',
                'drizzle-orm/*',
              ],
              message: 'packages/platform sits below db, runtime, and apps in the dependency DAG.',
            },
          ],
        },
      ],
    },
  },

  // 4. @dispatch/db MUST NOT import runtime, workflows, or apps
  {
    files: ['packages/db/src/**/*.ts'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          patterns: [
            {
              group: [
                '@dispatch/runtime',
                '@dispatch/workflows',
                '@dispatch/api',
                '@dispatch/worker',
                'express',
              ],
              message: 'packages/db must not depend on runtime, workflows, or application layers.',
            },
          ],
        },
      ],
    },
  },

  // 5. @dispatch/web MUST ONLY import @dispatch/contracts from the workspace (zero backend/Node imports)
  {
    files: ['apps/web/src/**/*.{ts,tsx}'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          patterns: [
            {
              group: [
                '@dispatch/platform',
                '@dispatch/db',
                '@dispatch/runtime',
                '@dispatch/workflows',
                '@dispatch/api',
                '@dispatch/worker',
                'express',
                'drizzle-orm',
                'drizzle-orm/*',
                'pg',
                'ioredis',
                '@aws-sdk/*',
                '@temporalio/*',
                'libfx',
                'libfx/*',
                'pino',
                'prom-client',
                '@opentelemetry/*',
                ...NODE_IO_PATTERNS,
              ],
              message:
                'Frontend apps/web may only import @dispatch/contracts from workspace packages and must never import Node built-ins or backend drivers.',
            },
          ],
        },
      ],
    },
  },

  // 5b. @dispatch/runtime MUST NOT import apps/*, express, or direct drizzle-orm queries
  {
    files: ['packages/runtime/src/**/*.ts'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          patterns: [
            {
              group: [
                '@dispatch/api',
                '@dispatch/worker',
                '@dispatch/web',
                'express',
                'drizzle-orm',
                'drizzle-orm/*',
                'pg',
              ],
              message:
                'packages/runtime must remain framework-agnostic and delegate persistence to @dispatch/db repositories.',
            },
          ],
        },
      ],
    },
  },

  // 6. Classic Layered API Delivery Boundary: Routes MUST NOT import DB/Drizzle/SQL drivers directly
  {
    files: ['apps/api/src/routes/**/*.ts'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          patterns: [
            {
              group: ['@dispatch/db', 'drizzle-orm', 'drizzle-orm/*', 'pg', 'ioredis', '@aws-sdk/*'],
              message:
                'API routes are thin HTTP controllers and must delegate persistence and infrastructure calls to apps/api/src/services/*.',
            },
          ],
        },
      ],
    },
  },

  // 7. @dispatch/api MUST NOT import @dispatch/worker or @dispatch/workflows directly
  {
    files: ['apps/api/src/**/*.ts'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          patterns: [
            {
              group: ['@dispatch/worker', '@dispatch/workflows'],
              message:
                'apps/api communicates with workers through TemporalOrchestrator in @dispatch/runtime.',
            },
          ],
        },
      ],
    },
  },

  // 8. @dispatch/worker MUST NOT import express, apps/api, or apps/web
  {
    files: ['apps/worker/src/**/*.ts'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          patterns: [
            {
              group: ['@dispatch/api', '@dispatch/web', 'express'],
              message:
                'apps/worker is an isolated Temporal worker process and must not import Express routers or web frontend modules.',
            },
          ],
        },
      ],
    },
  },
];
