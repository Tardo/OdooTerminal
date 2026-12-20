// @flow strict
// Copyright  Alexandre Díaz <dev@redneboa.es>
// License MIT (https://opensource.org/license/mit).

import i18n from 'i18next';
import callModel from '@odoo/osv/call_model';
import pickFile from '@terminal/utils/pick_file';
import csvParse from '@terminal/utils/csv_parse';
import encodeHTML from '@terminal/utils/encode_html';
import {getModelOptions} from './__utils__';
import {ARG} from '@tardo/trash/constants';
import type {CMDCallbackArgs, CMDCallbackContext, CMDDef} from '@tardo/trash/interpreter';
import type Terminal from '@odoo/terminal';

type LoadResponse = {
  ids: Array<number> | false,
  messages: Array<{type: string, message: string, record?: number, field?: string}>,
};

async function cmdImport(this: Terminal, kwargs: CMDCallbackArgs, ctx: CMDCallbackContext): Promise<Array<number>> {
  let content: string = kwargs.content;
  if (!content) {
    const {file} = await pickFile(i18n.t('cmdImport.aborted', 'Aborted by user. No file given...'));
    content = await file.text();
  }
  const [fields, ...rows] = csvParse(content, kwargs.delimiter);
  if (!fields || !rows.length) {
    throw new Error(i18n.t('cmdImport.error.empty', 'Nothing to import: the CSV needs a header and at least one row'));
  }
  const result = await callModel<LoadResponse>(kwargs.model, 'load', [fields, rows], null, await this.getContext());
  for (const msg of result.messages) {
    const line = `${msg.type}: ${typeof msg.record === 'number' ? `[row ${msg.record + 1}] ` : ''}${msg.message}`;
    if (msg.type === 'error') {
      ctx.screen.printError(encodeHTML(line));
    } else {
      ctx.screen.eprint(line);
    }
  }
  // load() doesn't raise on invalid rows: it returns ids=false and nothing is saved
  const ids = result.ids;
  if (!ids) {
    throw new Error(i18n.t('cmdImport.error.failed', 'Import failed: no record was saved'));
  }
  ctx.screen.print(
    i18n.t('cmdImport.result.imported', '{{count}} records imported into {{model}}', {
      count: ids.length,
      model: kwargs.model,
    }),
  );
  return ids;
}

export default function (): Partial<CMDDef> {
  return {
    definition: i18n.t('cmdImport.definition', 'Import records from a CSV file'),
    category: 'devtools',
    callback: cmdImport,
    options: getModelOptions,
    unsafe: true,
    detail: i18n.t(
      'cmdImport.detail',
      "Create or update records with the model 'load' method, like the Odoo import. The CSV header has the field names (use 'id' with xmlids to update and 'field/id' for relations). Without --content, a file is requested.",
    ),
    args: [
      [ARG.String, ['m', 'model'], true, i18n.t('cmdImport.args.model', 'The model technical name')],
      [ARG.String, ['c', 'content'], false, i18n.t('cmdImport.args.content', 'The CSV content')],
      [ARG.String, ['d', 'delimiter'], false, i18n.t('cmdImport.args.delimiter', 'The delimiter'), ','],
    ],
    example: '-m res.partner',
  };
}
