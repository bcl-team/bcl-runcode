import type { TConsoleOutput, TExecutionResult } from './script';

/** A console line of a script, already rendered to text so it can cross runtimes and the network safely. */
export type TScriptLog = {
  method: TConsoleOutput['method'];
  timestamp: string;
  text: string;
};

/** Outcome of a single run, already rendered to text: `result` is set when `ok`, `error` otherwise. */
export type TRunResult = { ok: boolean; result?: string; error?: string };

const MAX_DEPTH = 4;
const MAX_ITEMS = 100;
export const MAX_VALUE_LENGTH = 20000;
export const MAX_LOG_LENGTH = 4000;

export const truncate = (text: string, max: number): string => {
  if (text.length <= max) {
    return text;
  }
  return `${text.slice(0, max)}… [truncated ${text.length - max} chars]`;
};

const formatKey = (key: string): string => (/^[A-Za-z_$][\w$]*$/.test(key) ? key : JSON.stringify(key));

const formatList = (items: string[], total: number, open: string, close: string): string => {
  if (total > items.length) {
    items.push(`… ${total - items.length} more`);
  }
  return items.length ? `${open} ${items.join(', ')} ${close}` : `${open}${close}`;
};

/**
 * Renders any value as readable text. Unlike JSON.stringify it never throws and keeps
 * undefined, functions, bigints, errors, Map/Set and circular references visible.
 */
export const formatValue = (value: unknown, maxLength = MAX_VALUE_LENGTH): string => {
  const seen = new Set<object>();

  const format = (v: unknown, depth: number): string => {
    if (v === null) {
      return 'null';
    }

    switch (typeof v) {
      case 'undefined':
        return 'undefined';
      case 'string':
        return depth === 0 ? v : JSON.stringify(v);
      case 'number':
      case 'boolean':
        return String(v);
      case 'bigint':
        return `${v}n`;
      case 'symbol':
        return v.toString();
      case 'function':
        return `[Function ${v.name || 'anonymous'}]`;
    }

    const obj = v as object;

    if (obj instanceof Error) {
      return obj.stack || `${obj.name}: ${obj.message}`;
    }
    if (obj instanceof Date) {
      return Number.isNaN(obj.getTime()) ? 'Invalid Date' : obj.toISOString();
    }
    if (obj instanceof RegExp) {
      return obj.toString();
    }
    if (seen.has(obj)) {
      return '[Circular]';
    }
    if (depth >= MAX_DEPTH) {
      return Array.isArray(obj) ? '[Array]' : '[Object]';
    }

    seen.add(obj);
    try {
      if (Array.isArray(obj) || ArrayBuffer.isView(obj)) {
        const list = Array.from(obj as ArrayLike<unknown>);
        return formatList(
          list.slice(0, MAX_ITEMS).map((item) => format(item, depth + 1)),
          list.length,
          '[',
          ']',
        );
      }
      if (obj instanceof Map) {
        const entries = [...obj.entries()];
        return formatList(
          entries.slice(0, MAX_ITEMS).map(([k, item]) => `${format(k, depth + 1)} => ${format(item, depth + 1)}`),
          entries.length,
          'Map {',
          '}',
        );
      }
      if (obj instanceof Set) {
        const items = [...obj.values()];
        return formatList(
          items.slice(0, MAX_ITEMS).map((item) => format(item, depth + 1)),
          items.length,
          'Set {',
          '}',
        );
      }

      const keys = Object.keys(obj);
      return formatList(
        keys.slice(0, MAX_ITEMS).map((key) => {
          let rendered: string;
          try {
            rendered = format((obj as Record<string, unknown>)[key], depth + 1);
          } catch (e) {
            rendered = '[Getter threw]';
          }
          return `${formatKey(key)}: ${rendered}`;
        }),
        keys.length,
        '{',
        '}',
      );
    } catch (e) {
      return '[Unformattable]';
    } finally {
      seen.delete(obj);
    }
  };

  return truncate(format(value, 0), maxLength);
};

export const toScriptLog = (output: TConsoleOutput): TScriptLog => ({
  method: output.method,
  timestamp: output.timestamp,
  text: truncate(output.data.map((item) => formatValue(item, MAX_LOG_LENGTH)).join(' '), MAX_LOG_LENGTH),
});

export const toRunResult = (res: TExecutionResult): TRunResult =>
  res.ok ? { ok: true, result: formatValue(res.result) } : { ok: false, error: formatValue(res.error) };
