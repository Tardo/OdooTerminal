// @flow strict
// Copyright  Alexandre Díaz <dev@redneboa.es>
// License MIT (https://opensource.org/license/mit).

import i18n from 'i18next';
import writeRecord from '@odoo/orm/write_record';
import {applyActiveRecordDefaults, getModelOptions} from './__utils__';
import {ARG} from '@tardo/trash/constants';
import type {CMDCallbackArgs, CMDCallbackContext, CMDDef} from '@tardo/trash/interpreter';
import type Terminal from '@odoo/terminal';

async function cmdWriteModelRecord(this: Terminal, kwargs: CMDCallbackArgs, ctx: CMDCallbackContext) {
  applyActiveRecordDefaults(kwargs, 'list', this.hasUnsafeCmdGuard());
  return writeRecord(kwargs.model, kwargs.id, kwargs.value, await this.getContext(), kwargs.options).then(result => {
    ctx.screen.print(
      i18n.t('cmdWrite.result.success', '{{model}} record updated successfully', {
        model: kwargs.model,
      }),
    );
    return result;
  });
}

export default function (): Partial<CMDDef> {
  return {
    definition: i18n.t('cmdWrite.definition', 'Update record values'),
    callback: cmdWriteModelRecord,
    options: getModelOptions,
    unsafe: true,
    detail: i18n.t('cmdWrite.detail', 'Update record values.'),
    args: [
      [ARG.String, ['m', 'model'], false, i18n.t('cmdWrite.args.model', 'The model technical name (default: active model)')],
      [ARG.List | ARG.Number, ['i', 'id'], false, i18n.t('cmdWrite.args.id', "The record id's (default: active record)")],
      [ARG.Dictionary, ['v', 'value'], true, i18n.t('cmdWrite.args.value', 'The values to write')],
      [ARG.Dictionary, ['o', 'options'], false, i18n.t('cmdWrite.args.options', 'The options')],
    ],
    example: '-m res.partner -i [10, 4, 2] -v {street: "Diagon Alley"}',
  };
}
