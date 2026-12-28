// @flow strict
// Copyright  Alexandre Díaz <dev@redneboa.es>
// License MIT (https://opensource.org/license/mit).

import i18n from 'i18next';
import searchRead from '@odoo/orm/search_read';
import {getActiveId, getActiveModel} from '@odoo/utils/get_active_record';
import cachedSearchRead from '@odoo/net_utils/cached_search_read';
import type {CMDCallbackArgs} from '@tardo/trash/interpreter';
import type Terminal from '@odoo/terminal';

export async function searchModules(
  this: Terminal,
  module_names: $ReadOnlyArray<string> | string,
): Promise<Array<OdooSearchResponse>> {
  let domain: Array<OdooDomainTuple> = [];
  if (typeof module_names === 'string') {
    domain = [['name', '=', module_names]];
  } else if (module_names?.length === 1) {
    domain = [['name', '=', module_names[0]]];
  } else {
    domain = [['name', 'in', module_names]];
  }
  return searchRead('ir.module.module', domain, ['name', 'display_name'], await this.getContext());
}

export async function getModelOptions(this: Terminal, arg_name: string): Promise<Array<string>> {
  if (arg_name === 'model') {
    return cachedSearchRead(
      'options_ir.model_active',
      'ir.model',
      [],
      ['model'],
      await this.getContext({active_test: true}),
      undefined,
      {orderBy: 'model ASC'},
      item => item.model,
    );
  }
  return [];
}

/**
 * Fill the 'model' (and optionally 'id') arguments with the active record
 * ($RMOD / $RID) when the user didn't provide them.
 *
 * The 'id' is only inferred when it belongs to the active model: if the user
 * explicitly gives another model, the active id would point to an unrelated
 * record, so in that case the id must be given too.
 *
 * @param kwargs The command arguments (modified in place)
 * @param idMode 'list' (the command expects an array of ids), 'single' (the
 *   command expects one id) or null (the 'id' argument isn't inferred)
 * @param explicitOnly Reject missing arguments instead of filling them. For unsafe
 *   commands run by the AI agent: the user can navigate to another record between
 *   the approval and the execution
 */
export function applyActiveRecordDefaults(
  kwargs: CMDCallbackArgs,
  idMode: 'list' | 'single' | null = null,
  explicitOnly: boolean = false,
): void {
  const activeModel = getActiveModel();
  const modelGiven = typeof kwargs.model !== 'undefined';
  if (explicitOnly && (!modelGiven || (idMode !== null && typeof kwargs.id === 'undefined'))) {
    throw new Error(
      i18n.t(
        'activeRecord.error.explicitOnly',
        'Required arguments not set! ({{args}}). The AI agent must set them explicitly in commands that modify data',
        {args: idMode === null ? '--model' : '--model, --id'},
      ),
    );
  }
  if (!modelGiven) {
    if (typeof activeModel !== 'string' || activeModel === '') {
      throw new Error(
        i18n.t(
          'activeRecord.error.noModel',
          'Required arguments not set! (--model). There is no active model to use by default',
        ),
      );
    }
    kwargs.model = activeModel;
  }
  if (idMode === null || typeof kwargs.id !== 'undefined') {
    return;
  }
  const activeId = getActiveId();
  if ((modelGiven && kwargs.model !== activeModel) || !Number.isInteger(activeId) || Number(activeId) <= 0) {
    throw new Error(
      i18n.t(
        'activeRecord.error.noId',
        'Required arguments not set! (--id). There is no active record of the model {{model}} to use by default',
        {model: kwargs.model},
      ),
    );
  }
  kwargs.id = idMode === 'list' ? [activeId] : activeId;
}
