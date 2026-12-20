// @flow strict
// Copyright  Alexandre Díaz <dev@redneboa.es>
// License MIT (https://opensource.org/license/mit).

import i18n from 'i18next';
import callModel from '@odoo/osv/call_model';
import callModelMulti from '@odoo/osv/call_model_multi';
import searchRead from '@odoo/orm/search_read';
import {ARG} from '@tardo/trash/constants';
import type {CMDCallbackArgs, CMDCallbackContext, CMDDef} from '@tardo/trash/interpreter';
import type Terminal from '@odoo/terminal';

const BASE_FIELDS = ['name', 'model_id', 'interval_number', 'interval_type', 'nextcall', 'active'];
// Not present in every version (lastcall: 14+, failure_count: 18+)
const OPTIONAL_FIELDS = ['lastcall', 'failure_count'];

async function cmdCron(this: Terminal, kwargs: CMDCallbackArgs, ctx: CMDCallbackContext): Promise<mixed> {
  const context = await this.getContext();
  if (kwargs.id.length) {
    for (const cron_id of kwargs.id) {
      await callModelMulti<mixed>('ir.cron', [cron_id], 'method_direct_trigger', null, null, context);
      ctx.screen.print(i18n.t('cmdCron.result.triggered', 'Scheduled action {{id}} executed', {id: cron_id}));
    }
    return true;
  }

  const fields_info = await callModel<{[string]: mixed}>('ir.cron', 'fields_get', [OPTIONAL_FIELDS], null, context);
  const fields = [...BASE_FIELDS, ...OPTIONAL_FIELDS.filter(field => Object.hasOwn(fields_info, field))];
  const domain = kwargs.name ? [['name', 'ilike', kwargs.name]] : [];
  const records = await searchRead('ir.cron', domain, fields, {...context, active_test: !kwargs.all});
  const rows = records.map(rec => [
    String(rec.id),
    ...fields.map(field => {
      if (field === 'model_id') {
        // $FlowFixMe[incompatible-use]
        return rec.model_id ? String(rec.model_id[1]) : '';
      }
      return String(rec[field] ?? '');
    }),
  ]);
  ctx.screen.printTable(
    ['id', ...fields],
    rows,
    '',
    records.map(rec => (rec.active ? '' : 'row-inactive')),
  );
  return records;
}

export default function (): Partial<CMDDef> {
  return {
    definition: i18n.t('cmdCron.definition', 'List or run scheduled actions'),
    category: 'system',
    callback: cmdCron,
    unsafe: true,
    detail: i18n.t(
      'cmdCron.detail',
      'Without ids, list the scheduled actions (ir.cron) with their next execution. With ids, run them now.',
    ),
    args: [
      [ARG.List | ARG.Number, ['i', 'id'], false, i18n.t('cmdCron.args.id', 'The scheduled action ids to run now'), []],
      [ARG.String, ['n', 'name'], false, i18n.t('cmdCron.args.name', 'Filter by name')],
      [ARG.Flag, ['a', 'all'], false, i18n.t('cmdCron.args.all', 'Include the inactive ones'), false],
    ],
    example: '-n mail',
  };
}
