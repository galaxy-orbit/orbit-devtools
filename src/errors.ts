export interface ErrorFormatterOptions {
  showStack?: boolean;
  showSource?: boolean;
  showHelp?: boolean;
  colors?: boolean;
  maxStackFrames?: number;
}

export interface FormattedError {
  name: string;
  message: string;
  stack: StackFrame[];
  source?: SourceContext;
  help?: string[];
  raw: Error;
}

export interface StackFrame {
  function: string;
  file: string;
  line: number;
  column: number;
  isInternal: boolean;
  source?: string[];
}

export interface SourceContext {
  file: string;
  line: number;
  column: number;
  lines: { number: number; content: string; highlight: boolean }[];
}

const DEFAULT_OPTIONS: Required<ErrorFormatterOptions> = {
  showStack: true,
  showSource: true,
  showHelp: true,
  colors: true,
  maxStackFrames: 10,
};

const COLORS = {
  reset: '\x1b[0m',
  red: '\x1b[31m',
  green: '\x1b[32m',
  yellow: '\x1b[33m',
  blue: '\x1b[34m',
  magenta: '\x1b[35m',
  cyan: '\x1b[36m',
  gray: '\x1b[90m',
  bold: '\x1b[1m',
  dim: '\x1b[2m',
};

const ERROR_HINTS: Record<string, string[]> = {
  'Cannot find module': [
    'Check if the module is installed: bun install <module>',
    'Verify the import path is correct',
    'Check if the file exists at the specified path',
  ],
  'is not defined': [
    'Make sure the variable is declared before use',
    'Check for typos in the variable name',
    'Verify the import statement is correct',
  ],
  'Cannot read properties of undefined': [
    'Check if the object exists before accessing properties',
    'Use optional chaining: obj?.property',
    'Verify the data source is returning expected values',
  ],
  'Cannot read properties of null': [
    'Check if the value is null before accessing properties',
    'Use optional chaining: obj?.property',
    'Verify database queries are returning results',
  ],
  'ECONNREFUSED': [
    'Verify the service is running on the expected port',
    'Check firewall settings',
    'Confirm the connection string is correct',
  ],
  'ENOENT': [
    'Verify the file or directory exists',
    'Check the path for typos',
    'Use absolute paths when possible',
  ],
  'SyntaxError': [
    'Check for missing brackets, parentheses, or semicolons',
    'Verify JSON is valid if parsing JSON',
    'Look for unclosed strings or template literals',
  ],
  'TypeError': [
    'Check that the value is the expected type',
    'Use TypeScript for better type checking',
    'Add runtime type validation with Zod',
  ],
  'No provider for': [
    'Make sure the service is added to providers in the module',
    'Check if the module is imported correctly',
    'Use @Injectable() decorator on the service class',
  ],
  'circular dependency': [
    'Use forwardRef() to resolve circular dependencies',
    'Consider restructuring your modules',
    'Extract shared logic to a separate service',
  ],
};

function parseStackTrace(stack: string): StackFrame[] {
  const lines = stack.split('\n').slice(1);
  const frames: StackFrame[] = [];

  for (const line of lines) {
    const match = line.match(/at\s+(?:(.+?)\s+\()?(.+?):(\d+):(\d+)\)?/);
    
    if (match) {
      const [, fn, file, lineNum, column] = match;
      frames.push({
        function: fn || '<anonymous>',
        file: file || '',
        line: parseInt(lineNum || '0', 10),
        column: parseInt(column || '0', 10),
        isInternal: file?.includes('node_modules') || file?.includes('bun:') || file?.includes('node:internal') || false,
      });
    }
  }

  return frames;
}

async function getSourceContext(file: string, line: number, contextLines = 3): Promise<SourceContext | undefined> {
  try {
    const content = await Bun.file(file).text();
    const lines = content.split('\n');
    
    const start = Math.max(0, line - contextLines - 1);
    const end = Math.min(lines.length, line + contextLines);
    
    return {
      file,
      line,
      column: 0,
      lines: lines.slice(start, end).map((content, i) => ({
        number: start + i + 1,
        content,
        highlight: start + i + 1 === line,
      })),
    };
  } catch {
    return undefined;
  }
}

function getErrorHints(error: Error): string[] {
  const message = error.message;
  const hints: string[] = [];

  for (const [pattern, patternHints] of Object.entries(ERROR_HINTS)) {
    if (message.includes(pattern)) {
      hints.push(...patternHints);
    }
  }

  return hints;
}

export async function formatError(error: Error, options: ErrorFormatterOptions = {}): Promise<FormattedError> {
  const opts = { ...DEFAULT_OPTIONS, ...options };
  const stack = parseStackTrace(error.stack || '');
  
  let source: SourceContext | undefined;
  
  if (opts.showSource && stack.length > 0) {
    const firstUserFrame = stack.find((f) => !f.isInternal);
    if (firstUserFrame) {
      source = await getSourceContext(firstUserFrame.file, firstUserFrame.line);
    }
  }

  return {
    name: error.name,
    message: error.message,
    stack: stack.slice(0, opts.maxStackFrames),
    source,
    help: opts.showHelp ? getErrorHints(error) : undefined,
    raw: error,
  };
}

export function formatErrorToString(formatted: FormattedError, options: ErrorFormatterOptions = {}): string {
  const opts = { ...DEFAULT_OPTIONS, ...options };
  const c = opts.colors ? COLORS : { reset: '', red: '', green: '', yellow: '', blue: '', magenta: '', cyan: '', gray: '', bold: '', dim: '' };
  
  let output = '';
  
  output += `\n${c.red}${c.bold}${formatted.name}: ${formatted.message}${c.reset}\n`;
  
  if (formatted.source && opts.showSource) {
    output += `\n${c.cyan}  ${formatted.source.file}${c.reset}\n\n`;
    
    for (const line of formatted.source.lines) {
      const lineNum = String(line.number).padStart(4);
      
      if (line.highlight) {
        output += `${c.red}${c.bold}>${lineNum} |${c.reset} ${line.content}\n`;
      } else {
        output += `${c.gray} ${lineNum} |${c.reset} ${line.content}\n`;
      }
    }
    output += '\n';
  }
  
  if (opts.showStack) {
    output += `${c.gray}Stack trace:${c.reset}\n`;
    
    for (const frame of formatted.stack) {
      const color = frame.isInternal ? c.dim : '';
      output += `${color}    at ${frame.function} (${frame.file}:${frame.line}:${frame.column})${c.reset}\n`;
    }
    output += '\n';
  }
  
  if (formatted.help && formatted.help.length > 0 && opts.showHelp) {
    output += `${c.yellow}${c.bold}Possible solutions:${c.reset}\n`;
    
    for (const hint of formatted.help) {
      output += `${c.yellow}  • ${hint}${c.reset}\n`;
    }
    output += '\n';
  }
  
  return output;
}

export async function prettyPrintError(error: Error, options?: ErrorFormatterOptions): Promise<void> {
  const formatted = await formatError(error, options);
  console.log(formatErrorToString(formatted, options));
}

export function createErrorMiddleware(options?: ErrorFormatterOptions) {
  return async (request: Request, next: () => Promise<Response>): Promise<Response> => {
    try {
      return await next();
    } catch (error: any) {
      const formatted = await formatError(error, options);
      
      await prettyPrintError(error, options);
      
      const isProduction = process.env.NODE_ENV === 'production';
      
      const statusCode = error.status || error.statusCode || 500;
      return new Response(
        JSON.stringify({
          statusCode,
          message: error.message,
          error: error.name,
          ...(error.code ? { code: error.code } : {}),
          ...(isProduction ? {} : {
            stack: formatted.stack,
            help: formatted.help,
          }),
        }),
        {
          status: statusCode,
          headers: { 'Content-Type': 'application/json' },
        }
      );
    }
  };
}

export class BetterError extends Error {
  /** HTTP status code used by createErrorMiddleware. Subclasses override this. */
  readonly statusCode: number = 500;

  constructor(
    message: string,
    public code?: string,
    public context?: Record<string, unknown>
  ) {
    super(message);
    this.name = this.constructor.name;
    Error.captureStackTrace?.(this, this.constructor);
  }

  toJSON() {
    return {
      name: this.name,
      message: this.message,
      code: this.code,
      context: this.context,
    };
  }
}

export class ValidationError extends BetterError {
  override readonly statusCode = 400;

  constructor(message: string, public fields: Record<string, string[]>) {
    super(message, 'VALIDATION_ERROR', { fields });
  }
}

export class NotFoundError extends BetterError {
  override readonly statusCode = 404;

  constructor(resource: string, id?: string) {
    super(
      id ? `${resource} with id ${id} not found` : `${resource} not found`,
      'NOT_FOUND',
      { resource, id }
    );
  }
}

export class UnauthorizedError extends BetterError {
  override readonly statusCode = 401;

  constructor(message = 'Unauthorized') {
    super(message, 'UNAUTHORIZED');
  }
}

export class ForbiddenError extends BetterError {
  override readonly statusCode = 403;

  constructor(message = 'Forbidden') {
    super(message, 'FORBIDDEN');
  }
}

export class ConflictError extends BetterError {
  override readonly statusCode = 409;

  constructor(message: string, resource?: string) {
    super(message, 'CONFLICT', { resource });
  }
}
