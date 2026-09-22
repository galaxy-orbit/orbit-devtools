import { describe, test, expect } from 'bun:test';
import {
  formatError,
  formatErrorToString,
  createErrorMiddleware,
  BetterError,
  ValidationError,
  NotFoundError,
  UnauthorizedError,
  ForbiddenError,
  ConflictError,
} from './errors';

describe('formatError — stack parsing and source context', () => {
  test('parses stack frames with function, file, line, column', async () => {
    function boom() {
      throw new Error('stack parsing test');
    }

    try {
      boom();
    } catch (e) {
      const formatted = await formatError(e as Error, { showSource: false });
      expect(formatted.name).toBe('Error');
      expect(formatted.message).toBe('stack parsing test');
      expect(formatted.stack.length).toBeGreaterThan(0);
      expect(formatted.stack[0].function).toContain('boom');
      expect(formatted.stack[0].line).toBeGreaterThan(0);
    }
  });

  test('marks bun: and node_modules frames as internal', async () => {
    const error = new Error('internal detection');
    error.stack = [
      'Error: internal detection',
      '    at userFn (/project/src/main.ts:10:5)',
      '    at Module._load (node:internal/modules/cjs/loader:1105:14)',
      '    at step (bun:wrap:1:1)',
      '    at thing (node_modules/pkg/index.js:5:2)',
    ].join('\n');

    const formatted = await formatError(error, { showSource: false });
    expect(formatted.stack[0].isInternal).toBe(false);
    expect(formatted.stack[1].isInternal).toBe(true);
    expect(formatted.stack[2].isInternal).toBe(true);
    expect(formatted.stack[3].isInternal).toBe(true);
  });

  test('maxStackFrames limits the parsed stack', async () => {
    const error = new Error('limit test');
    error.stack = ['Error: limit test'].concat(
      Array.from({ length: 20 }, (_, i) => `    at frame${i} (/project/src/f${i}.ts:${i + 1}:1)`),
    ).join('\n');

    const formatted = await formatError(error, { maxStackFrames: 5, showSource: false });
    expect(formatted.stack).toHaveLength(5);
    expect(formatted.stack[4].function).toBe('frame4');
  });

  test('unparseable lines are skipped, function-less frames become <anonymous>', async () => {
    const error = new Error('anon frame');
    error.stack = [
      'Error: anon test',
      '    at /project/src/file.ts:3:9',
      '    this line does not match anything',
      '    at namedFn (/project/src/other.ts:8:2)',
    ].join('\n');

    const formatted = await formatError(error, { showSource: false });
    const fns = formatted.stack.map((f) => f.function);
    expect(fns).toContain('<anonymous>');
    expect(fns).toContain('namedFn');
  });

  test('help hints match known error messages', async () => {
    const cases: Array<[string, string]> = [
      ["Cannot read properties of undefined (reading 'x')", 'optional chaining'],
      ['No provider for UsersService', 'providers in the module'],
      ['ECONNREFUSED 127.0.0.1:5432', 'service is running'],
      ['ENOENT: no such file', 'file or directory exists'],
    ];

    for (const [message, hintFragment] of cases) {
      const formatted = await formatError(new Error(message), { showSource: false });
      expect(formatted.help?.some((h) => h.includes(hintFragment))).toBe(true);
    }
  });

  test('unknown errors get no hints; showHelp:false strips them', async () => {
    const plain = await formatError(new Error('totally unique message xyz'), { showSource: false });
    expect(plain.help).toEqual([]);

    const noHelp = await formatError(
      new Error('Cannot find module "x"'),
      { showHelp: false, showSource: false },
    );
    expect(noHelp.help).toBeUndefined();
  });
});

describe('formatErrorToString', () => {
  test('includes name, message, stack, and solutions sections', async () => {
    const formatted = await formatError(new Error('Cannot find module "orbit-x"'), { showSource: false });
    const output = formatErrorToString(formatted, { colors: false });

    expect(output).toContain('Error: Cannot find module "orbit-x"');
    expect(output).toContain('Stack trace:');
    expect(output).toContain('Possible solutions:');
    expect(output).toContain('bun install');
  });

  test('colors: false emits no ANSI escape codes', async () => {
    const formatted = await formatError(new Error('plain output'), { showSource: false });
    const output = formatErrorToString(formatted, { colors: false });
    expect(output).not.toContain('\x1b[');
    expect(output).toContain('Error: plain output');
  });

  test('colors: true emits ANSI escape codes', () => {
    const formatted = {
      name: 'TestError',
      message: 'msg',
      stack: [{ function: 'fn', file: '/f.ts', line: 1, column: 1, isInternal: false }],
    } as any;
    const output = formatErrorToString(formatted, { colors: true, showSource: false });
    expect(output).toContain('\x1b[31m');
  });

  test('showStack:false omits the stack section', async () => {
    const formatted = await formatError(new Error('minimal'), { showSource: false });
    const output = formatErrorToString(formatted, { showStack: false, colors: false });
    expect(output).not.toContain('Stack trace:');
    expect(output).toContain('Error: minimal');
  });
});

describe('BetterError hierarchy', () => {
  test('name derives from constructor, code and context flow through', () => {
    const err = new BetterError('custom failure', 'CUSTOM_42', { attempt: 3 });
    expect(err.name).toBe('BetterError');
    expect(err.code).toBe('CUSTOM_42');
    expect(err.context).toEqual({ attempt: 3 });
    expect(err.toJSON()).toEqual({
      name: 'BetterError',
      message: 'custom failure',
      code: 'CUSTOM_42',
      context: { attempt: 3 },
    });
  });

  test('ValidationError carries field errors', () => {
    const err = new ValidationError('Invalid input', { email: ['required'], age: ['must be positive'] });
    expect(err.code).toBe('VALIDATION_ERROR');
    expect(err.fields.email).toEqual(['required']);
    expect((err.toJSON() as any).context.fields).toEqual({ email: ['required'], age: ['must be positive'] });
  });

  test('NotFoundError message varies with and without id', () => {
    expect(new NotFoundError('User').message).toBe('User not found');
    expect(new NotFoundError('User', '42').message).toBe('User with id 42 not found');
    expect(new NotFoundError('User', '42').code).toBe('NOT_FOUND');
  });

  test('error subclasses keep their codes', () => {
    expect(new UnauthorizedError().code).toBe('UNAUTHORIZED');
    expect(new ForbiddenError().code).toBe('FORBIDDEN');
    expect(new ConflictError('Duplicate', 'Order').code).toBe('CONFLICT');
    expect(new ConflictError('Duplicate', 'Order').context).toEqual({ resource: 'Order' });
    expect(new UnauthorizedError('Session expired').message).toBe('Session expired');
  });

  test('subclasses are instanceof Error and BetterError', () => {
    const err = new ValidationError('v', {});
    expect(err).toBeInstanceOf(Error);
    expect(err).toBeInstanceOf(BetterError);
    expect(err.name).toBe('ValidationError');
  });
});

describe('createErrorMiddleware', () => {
  const middleware = createErrorMiddleware({ showSource: false });

  test('passes successful responses through untouched', async () => {
    const response = await middleware(new Request('http://x/'), async () =>
      new Response('all good', { status: 200 }),
    );
    expect(response.status).toBe(200);
    expect(await response.text()).toBe('all good');
  });

  test('converts thrown errors to JSON with stack + help in dev mode', async () => {
    process.env.NODE_ENV = 'development';
    const response = await middleware(new Request('http://x/'), async () => {
      throw new Error('No provider for UsersService');
    });
    const body = await response.json();

    expect(response.status).toBe(500);
    expect(body.statusCode).toBe(500);
    expect(body.message).toBe('No provider for UsersService');
    expect(body.error).toBe('Error');
    expect(Array.isArray(body.stack)).toBe(true);
    expect(body.help.length).toBeGreaterThan(0);
    delete process.env.NODE_ENV;
  });

  test('production mode omits stack and help from the response', async () => {
    process.env.NODE_ENV = 'production';
    const response = await middleware(new Request('http://x/'), async () => {
      throw new Error('secret internals');
    });
    const body = await response.json();

    expect(body.stack).toBeUndefined();
    expect(body.help).toBeUndefined();
    expect(body.message).toBe('secret internals');
    delete process.env.NODE_ENV;
  });

  test('error.status is respected as the response status', async () => {
    const response = await middleware(new Request('http://x/'), async () => {
      const err: any = new Error('teapot');
      err.status = 418;
      throw err;
    });
    expect(response.status).toBe(418);
    const body = await response.json();
    expect(body.statusCode).toBe(418);
  });
});
