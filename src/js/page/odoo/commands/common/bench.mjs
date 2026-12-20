// @flow strict
// Copyright  Alexandre Díaz <dev@redneboa.es>
// License MIT (https://opensource.org/license/mit).

import i18n from 'i18next';
import {ARG} from '@tardo/trash/constants';
import type {CMDCallbackArgs, CMDCallbackContext, CMDDef} from '@tardo/trash/interpreter';
import type Terminal from '@odoo/terminal';

export function benchStats(times: $ReadOnlyArray<number>): {min: number, max: number, avg: number, p95: number} {
  const sorted = [...times].sort((a, b) => a - b);
  const total = sorted.reduce((acc, time) => acc + time, 0);
  return {
    min: sorted[0],
    max: sorted[sorted.length - 1],
    avg: total / sorted.length,
    p95: sorted[Math.min(sorted.length - 1, Math.ceil(sorted.length * 0.95) - 1)],
  };
}

async function cmdBench(this: Terminal, kwargs: CMDCallbackArgs, ctx: CMDCallbackContext) {
  if (kwargs.times < 1) {
    throw new Error(i18n.t('cmdBench.error.times', 'The number of runs must be greater than 0'));
  }
  const times = [];
  for (let x = 0; x < kwargs.times; ++x) {
    const start = performance.now();
    await this.executeAll(kwargs.code, false, true, false, false);
    times.push(performance.now() - start);
  }
  const stats = benchStats(times);
  const fmt = (num: number) => `${num.toFixed(1)} ms`;
  ctx.screen.printTable(
    [i18n.t('cmdBench.table.runs', 'Runs'), 'min', 'avg', 'p95', 'max'],
    [[String(kwargs.times), fmt(stats.min), fmt(stats.avg), fmt(stats.p95), fmt(stats.max)]],
  );
  return stats;
}

export default function (): Partial<CMDDef> {
  return {
    definition: i18n.t('cmdBench.definition', 'Measure how long a command takes'),
    category: 'devtools',
    callback: cmdBench,
    detail: i18n.t(
      'cmdBench.detail',
      'Run TraSH code several times without printing its output and show the min, average, p95 and max time.',
    ),
    args: [
      [ARG.String, ['c', 'code'], true, i18n.t('cmdBench.args.code', 'The TraSH code to run')],
      [ARG.Number, ['n', 'times'], false, i18n.t('cmdBench.args.times', 'How many times to run it'), 5],
    ],
    example: "-c 'search -m res.partner -f name' -n 10",
  };
}
