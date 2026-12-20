// @flow strict
// Copyright  Alexandre Díaz <dev@redneboa.es>
// License MIT (https://opensource.org/license/mit).

import i18n from 'i18next';
import formatCellValue from '@terminal/utils/format_cell_value';
import encodeHTML from '@terminal/utils/encode_html';
import renderTable from '@terminal/templates/screen_table';
import {ARG} from '@tardo/trash/constants';
import type {CMDCallbackArgs, CMDCallbackContext, CMDDef} from '@tardo/trash/interpreter';
import type Terminal from '@odoo/terminal';

export type RPCLogEntry = {
  model: string,
  method: string,
  args: $ReadOnlyArray<mixed>,
  kwargs: {[string]: mixed},
  ms: number,
  error: boolean,
};

type ParsedCall = {model: string, method: string, args: $ReadOnlyArray<mixed>, kwargs: {[string]: mixed}};

const MAX_ENTRIES = 500;
const entries: Array<RPCLogEntry> = [];
let recording = false;
let patched = false;

function parseCall(body: mixed): ?ParsedCall {
  if (typeof body !== 'string') {
    return null;
  }
  let data;
  try {
    data = JSON.parse(body);
  } catch (_e) {
    return null;
  }
  const params = data?.params;
  if (!params || typeof params.model !== 'string' || typeof params.method !== 'string') {
    return null;
  }
  return {model: params.model, method: params.method, args: params.args ?? [], kwargs: params.kwargs ?? {}};
}

// Added when the request is sent (the caller may read the log before 'loadend'); returns the 'done' callback
function addEntry(call: ParsedCall): (error: boolean) => void {
  const start = performance.now();
  const entry: RPCLogEntry = {...call, ms: 0, error: false};
  entries.push(entry);
  if (entries.length > MAX_ENTRIES) {
    entries.shift();
  }
  return (error: boolean) => {
    entry.ms = performance.now() - start;
    entry.error = error;
  };
}

function hasRPCError(text: string): boolean {
  try {
    return Boolean(JSON.parse(text)?.error);
  } catch (_e) {
    return false;
  }
}

// Patched once and never restored: other wrappers (the AI watchdog) may be chained on top
function patchNetwork() {
  if (patched) {
    return;
  }
  patched = true;
  const origFetch = window.fetch;
  // $FlowFixMe[cannot-write]
  window.fetch = function (this: mixed, ...args: Array<mixed>): Promise<Response> {
    // $FlowFixMe[incompatible-use]
    const call = recording ? parseCall(args[1]?.body) : null;
    const done = call ? addEntry(call) : null;
    // $FlowFixMe[incompatible-call]
    const result = origFetch.apply(this, args);
    if (done) {
      result
        .then(res => res.clone().text())
        .then(text => done(hasRPCError(text)))
        .catch(() => done(true));
    }
    return result;
  };

  // $FlowFixMe[method-unbinding]
  const origSend = XMLHttpRequest.prototype.send;
  // $FlowFixMe[cannot-write]
  XMLHttpRequest.prototype.send = function (this: XMLHttpRequest, ...args: Array<mixed>): mixed {
    const call = recording ? parseCall(args[0]) : null;
    if (call) {
      const done = addEntry(call);
      this.addEventListener('loadend', () =>
        done(this.status < 200 || this.status >= 300 || hasRPCError(this.responseText)),
      );
    }
    // $FlowFixMe[incompatible-call]
    return origSend.apply(this, args);
  };
}

export function toTraSH(log: $ReadOnlyArray<RPCLogEntry>): string {
  return log
    .map(entry => {
      // 'call' adds the current context
      const {context: _context, ...kwargs} = entry.kwargs;
      let line = `call -m ${entry.model} -c ${entry.method} -a ${JSON.stringify(entry.args)}`;
      if (Object.keys(kwargs).length) {
        line += ` -k ${JSON.stringify(kwargs)}`;
      }
      return line;
    })
    .join('\n');
}

async function cmdRPCLog(this: Terminal, kwargs: CMDCallbackArgs, ctx: CMDCallbackContext): Promise<mixed> {
  switch (kwargs.operation) {
    case 'start':
      patchNetwork();
      recording = true;
      ctx.screen.print(i18n.t('cmdRPCLog.result.started', 'Recording the RPC calls'));
      return true;
    case 'stop':
      recording = false;
      ctx.screen.print(i18n.t('cmdRPCLog.result.stopped', 'RPC recording stopped'));
      return true;
    case 'clear':
      entries.length = 0;
      return true;
    case 'script': {
      const script = toTraSH(entries);
      ctx.screen.eprint(script, false, 'line-pre');
      return script;
    }
    default: {
      const rows = entries.map((entry, index) => [
        String(index),
        entry.error ? `<span class='text-danger'>${encodeHTML(entry.model)}</span>` : encodeHTML(entry.model),
        encodeHTML(entry.method),
        formatCellValue(entry.args),
        `${entry.ms.toFixed(0)} ms`,
      ]);
      // Not printTable: it would escape the HTML of the cells
      ctx.screen.print(renderTable(['#', 'model', 'method', 'args', i18n.t('cmdRPCLog.table.time', 'time')], rows));
      return [...entries];
    }
  }
}

export default function (): Partial<CMDDef> {
  return {
    definition: i18n.t('cmdRPCLog.definition', 'Record the RPC calls of the page'),
    category: 'devtools',
    callback: cmdRPCLog,
    detail: i18n.t(
      'cmdRPCLog.detail',
      "Record the model calls made by the page (and the terminal) with their time. 'script' turns them into 'call' commands. Keeps the last {{max}} calls.",
      {max: MAX_ENTRIES},
    ),
    args: [
      [
        ARG.String,
        ['o', 'operation'],
        false,
        i18n.t('cmdRPCLog.args.operation', 'The operation'),
        'show',
        ['start', 'stop', 'show', 'clear', 'script'],
      ],
    ],
    example: '-o start',
  };
}
