// @flow strict
// Copyright  Alexandre Díaz <dev@redneboa.es>
// License MIT (https://opensource.org/license/mit).

import i18n from 'i18next';
import unlinkRecord from '@odoo/orm/unlink_record';
import {applyActiveRecordDefaults, getModelOptions} from './__utils__';
import {ARG} from '@tardo/trash/constants';
import type {CMDCallbackArgs, CMDCallbackContext, CMDDef} from '@tardo/trash/interpreter';
import type Terminal from '@odoo/terminal';

async function cmdUnlinkModelRecord(this: Terminal, kwargs: CMDCallbackArgs, ctx: CMDCallbackContext) {
  applyActiveRecordDefaults(kwargs, null, this.hasUnsafeCmdGuard());
  return unlinkRecord(kwargs.model, kwargs.id, await this.getContext(), kwargs.options).then(result => {
    ctx.screen.print(
      i18n.t('cmdUnlink.result.success', '{{model}} record deleted successfully', {
        model: kwargs.model,
      }),
    );
    return result;
  });
}

export default function (): Partial<CMDDef> {
  return {
    definition: i18n.t('cmdUnlink.definition', 'Unlink record'),
    callback: cmdUnlinkModelRecord,
    options: getModelOptions,
    unsafe: true,
    detail: i18n.t('cmdUnlink.detail', 'Delete a record.'),
    args: [
      [ARG.String, ['m', 'model'], false, i18n.t('cmdUnlink.args.model', 'The model technical name (default: active model)')],
      [ARG.List | ARG.Number, ['i', 'id'], true, i18n.t('cmdUnlink.args.id', "The record id's")],
      [ARG.Dictionary, ['o', 'options'], false, i18n.t('cmdUnlink.args.options', 'The options')],
    ],
    example: '-m res.partner -i [10, 4, 2]',
  };
}
