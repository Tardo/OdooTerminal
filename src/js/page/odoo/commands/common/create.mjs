// @flow strict
// Copyright  Alexandre Díaz <dev@redneboa.es>
// License MIT (https://opensource.org/license/mit).

import i18n from 'i18next';
import doAction from '@odoo/base/do_action';
import createRecord from '@odoo/orm/create_record';
import {applyActiveRecordDefaults, getModelOptions} from './__utils__';
// $FlowFixMe[untyped-import]
import Recordset from '@terminal/core/recordset';
import renderRecordCreated from '@odoo/templates/record_created';
import {ARG} from '@tardo/trash/constants';
import type {CMDCallbackArgs, CMDCallbackContext, CMDDef} from '@tardo/trash/interpreter';
import type Terminal from '@odoo/terminal';

async function cmdCreateModelRecord(this: Terminal, kwargs: CMDCallbackArgs, ctx: CMDCallbackContext): Promise<> {
  applyActiveRecordDefaults(kwargs, null, this.hasUnsafeCmdGuard());
  if (typeof kwargs.value === 'undefined') {
    await doAction({
      type: 'ir.actions.act_window',
      res_model: kwargs.model,
      views: [[false, 'form']],
      target: 'current',
    });
    this.doHide();
    return;
  }

  const results = await createRecord(kwargs.model, kwargs.value, await this.getContext(), kwargs.options);
  ctx.screen.print(renderRecordCreated(kwargs.model, results));

  const records = [];
  kwargs.value.forEach((item, index) => {
    records.push({
      ...item,
      id: results[index],
    });
  });
  return Recordset.make(kwargs.model, records);
}

export default function (): Partial<CMDDef> {
  return {
    definition: i18n.t('cmdCreate.definition', 'Create new record'),
    callback: cmdCreateModelRecord,
    options: getModelOptions,
    unsafe: true,
    detail: i18n.t('cmdCreate.detail', 'Without -v: opens an empty form view for the model. With -v: creates records directly in the database and returns a Recordset with the new IDs. -v accepts a list of value dicts.'),
    args: [
      [ARG.String, ['m', 'model'], false, i18n.t('cmdCreate.args.model', 'The model technical name (default: active model)')],
      [ARG.List | ARG.Dictionary, ['v', 'value'], false, i18n.t('cmdCreate.args.value', 'The values to write')],
      [ARG.Dictionary, ['o', 'options'], false, i18n.t('cmdCreate.args.options', 'The options')],
    ],
    example: '-m res.partner -v {name: "Poldoore"}',
  };
}
