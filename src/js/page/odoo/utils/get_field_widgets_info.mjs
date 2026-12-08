// @flow strict
// Copyright  Alexandre Díaz <dev@redneboa.es>
// License MIT (https://opensource.org/license/mit).

export type FieldWidgetInfo = {name: string, label: string, type: string, required: boolean, readonly: boolean};

// Metadata (label, widget type, required/readonly flags) for every Odoo form field currently rendered
// under `root` — shared by the `inspect -e field` command and the AI watchdog's consult,
// so both reason about the same notion of "what fields exist and which are required".
export default function getFieldWidgetsInfo(root: Element): $ReadOnlyArray<FieldWidgetInfo> {
  // $FlowFixMe[prop-missing]
  const els: $ReadOnlyArray<Element> = Array.from(root.querySelectorAll('.o_field_widget[name]'));
  const seenNames: Set<string> = new Set();
  const result: Array<FieldWidgetInfo> = [];
  for (const el of els) {
    // One2many/many2many row cells (order lines, etc.) belong to a sub-record, not the form's
    // own record — getFormRecord().read() only resolves field names against the top record's
    // data, so a row field name leaking in here reads back as `undefined` and gets misreported
    // as "required and empty" even when the row is filled in. Row data has its own reader
    // (see consult.mjs buildRowsSnapshot / `inspect -e list`).
    // Odoo 11-15 keep invisible widgets in the DOM; a view may declare the same field twice
    // with opposite invisible/readonly conditions, so only the visible copy describes it.
    if (el.closest('.o_data_row') !== null || el.closest('.o_invisible_modifier') !== null) {
      continue;
    }
    const name = el.getAttribute('name') ?? '';
    if (name.length === 0 || seenNames.has(name)) {
      continue;
    }
    seenNames.add(name);
    const typeClass = Array.from(el.classList).find(c => c.startsWith('o_field_') && c !== 'o_field_widget') ?? '';
    const ftype = typeClass.length > 0 ? typeClass.slice('o_field_'.length) : 'unknown';
    const required = el.closest('.o_required_modifier') !== null || el.getAttribute('aria-required') === 'true';
    // Field-level modifier only (state locks, readonly attrs): the form-level view mode of
    // Odoo <= 15 (.o_form_readonly) is not a lock, `form -o edit` switches out of it.
    // shortcut: class assumed on Odoo 11-20 field widgets, only checked by test_form; verify per version if a lock is missed.
    const readonly = el.closest('.o_readonly_modifier') !== null;

    let label = '';
    // $FlowFixMe[prop-missing]
    const labelEl = document.querySelector(`.o_form_label[for="${name}"], label[for="${name}"]`);
    if (labelEl !== null && typeof labelEl !== 'undefined') {
      label = (labelEl.textContent ?? '').trim();
    }
    if (label.length === 0) {
      const row = el.closest('.o_wrap_field, tr');
      if (row !== null && typeof row !== 'undefined') {
        // $FlowFixMe[prop-missing]
        const labelCell = row.querySelector('.o_form_label, .o_td_label label');
        if (labelCell !== null && typeof labelCell !== 'undefined') {
          label = (labelCell.textContent ?? '').trim();
        }
      }
    }

    result.push({name, label, type: ftype, required, readonly});
  }
  return result;
}
