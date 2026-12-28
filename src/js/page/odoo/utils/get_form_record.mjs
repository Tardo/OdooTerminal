// @flow strict
// Copyright  Alexandre Díaz <dev@redneboa.es>
// License MIT (https://opensource.org/license/mit).

import getOdooRoot from './get_odoo_root';
import callModel from '@odoo/osv/call_model';
import getOdooVersion from './get_odoo_version';

type FieldDef = {type?: string, relation?: string};

// Legacy (Odoo 11–13): probe well-known direct property paths on the action
// manager's inner_widget (a ViewManager in 11-13) to reach the FormController
// without recursively walking the entire widget tree (which can hang).
// $FlowFixMe[unclear-type]
function findLegacyFormController(root: Object): Object | null {
  try {
    // $FlowFixMe[prop-missing]
    const vm = root.action_manager?.inner_widget;
    if (!vm) return null;
    // Candidate paths used across Odoo 11-13 ViewManager implementations
    const candidates = [
      vm,                            // inner_widget IS the FormController
      // $FlowFixMe[prop-missing]
      vm.active_view?.controller,    // ViewManager.active_view.controller
      // $FlowFixMe[prop-missing]
      vm.current_view?.controller,   // alternate property name
      // $FlowFixMe[prop-missing]
      vm.views?.form?.controller,    // ViewManager.views['form'].controller
    ];
    for (const c of candidates) {
      // $FlowFixMe[prop-missing]
      if (c?.model?.localData && typeof c.handle === 'string') {
        return c;
      }
    }
  } catch (_e) {}
  return null;
}

// OWL (Odoo 15+): walk the component tree looking for a component whose model.root has an update() method —
// that's the FormController's record (16+) — or a legacy FormController behind a ViewAdapter (`widget`, 15).
// Owl 1 (15) keeps components in `__owl__.children`, Owl 2 (16+) keeps nodes holding `.component`.
// $FlowFixMe[unclear-type]
function findOwlFormRoot(component: Object | null, depth: number, legacy: boolean = false): Object | null {
  if (!component || depth > 30) {
    return null;
  }
  try {
    if (legacy) {
      // $FlowFixMe[prop-missing]
      const widget = component.widget;
      if (widget?.model?.localData && typeof widget.handle === 'string') {
        return widget;
      }
    } else {
      // $FlowFixMe[prop-missing]
      const model = component.model;
      // $FlowFixMe[prop-missing]
      if (model?.root && typeof model.root.update === 'function') {
        // $FlowFixMe[prop-missing]
        return model.root;
      }
    }
  } catch (_e) {
    // ignore
  }
  // $FlowFixMe[prop-missing]
  const children = component.__owl__?.children ?? {};
  for (const child of Object.values(children)) {
    // $FlowFixMe[prop-missing]
    const result = findOwlFormRoot(child?.component ?? child ?? null, depth + 1, legacy);
    if (result !== null) {
      return result;
    }
  }
  return null;
}

// The service lookup may hand back a legacy adapter instead of the WebClient: also try the debug root.
// $FlowFixMe[unclear-type]
function getOwlRoots(): Array<Object> {
  const roots = [];
  try {
    roots.push(getOdooRoot());
  } catch (_e) {
    // no service root
  }
  // $FlowFixMe[prop-missing]
  const debugRoot = typeof odoo !== 'undefined' ? odoo.__WOWL_DEBUG__?.root : null;
  if (debugRoot && !roots.includes(debugRoot)) {
    roots.push(debugRoot);
  }
  return roots;
}

// For any many2one field whose value is a bare integer, fetch the display_name
// and convert to [id, display_name] — the canonical Odoo wire format understood
// by both RelationalModel.root.update and legacy trigger_up('field_changed').
// Odoo 19+ Record expects many2one values as {id, display_name}, older versions as [id, display_name]
function m2oValue(id: number, display_name: string): mixed {
  const ver = getOdooVersion('major');
  return typeof ver === 'number' && ver >= 19 ? {id, display_name} : [id, display_name];
}

async function enrichMany2oneValues(
  fields: {[string]: FieldDef},
  changes: {[string]: mixed},
  context: {[string]: mixed},
): Promise<{[string]: mixed}> {
  const result: {[string]: mixed} = {};
  for (const [fieldName, value] of Object.entries(changes)) {
    const fieldDef = fields[fieldName];
    if (
      fieldDef?.type === 'many2one' &&
      typeof value === 'number' &&
      typeof fieldDef.relation === 'string'
    ) {
      try {
        const rows: Array<{display_name?: mixed, ...}> = await callModel(
          fieldDef.relation,
          'read',
          [[value], ['display_name']],
          {},
          context,
        );
        const displayName: mixed = rows[0]?.display_name;
        result[fieldName] = m2oValue(value, typeof displayName === 'string' ? displayName : String(value));
      } catch (_e) {
        result[fieldName] = m2oValue(value, String(value));
      }
    } else if (fieldDef?.type === 'many2one' && Array.isArray(value) && typeof value[0] === 'number') {
      // Given as [id, display_name]
      result[fieldName] = m2oValue(value[0], String(value[1] ?? value[0]));
    } else {
      result[fieldName] = value;
    }
  }
  return result;
}

export type FormRecordAdapter = {
  read(fields: $ReadOnlyArray<string>): {[string]: mixed},
  save(): Promise<void>,
  update(changes: {[string]: mixed}, context: {[string]: mixed}): Promise<void>,
};

// Returns an adapter to read/edit the currently open form view's in-memory
// record, or null if no form is found.
// OWL path (Odoo 16+) is tried first; then the legacy BasicModel path (11–15).
export default function getFormRecord(): FormRecordAdapter | null {
  // OWL path (Odoo 16+)
  try {
    // $FlowFixMe[unclear-type]
    let found: Object | null = null;
    for (const root of getOwlRoots()) {
      found = findOwlFormRoot(root, 0);
      if (found !== null) break;
    }
    const record = found;
    if (record !== null) {
      return {
        read: fields => {
          // $FlowFixMe[prop-missing]
          const data: {[string]: mixed} = record.data ?? {};
          const result: {[string]: mixed} = {};
          for (const f of fields) {
            result[f] = data[f];
          }
          return result;
        },
        save: async () => {
          // $FlowFixMe[prop-missing]
          const result: mixed = record.save();
          // $FlowFixMe[prop-missing]
          if (result !== null && result !== undefined && typeof result.then === 'function') {
            // $FlowFixMe[incompatible-call]
            await result;
          }
        },
        update: async (changes, context) => {
          // $FlowFixMe[prop-missing]
          const fields: {[string]: FieldDef} = record.fields ?? {};
          const enriched = await enrichMany2oneValues(fields, changes, context);
          await record.update(enriched);
        },
      };
    }
  } catch (_e) {
    // not OWL or root unavailable
  }

  // Legacy path (Odoo 11–15): BasicModel via action_manager
  try {
    const root = getOdooRoot();
    // Odoo 14-15 keeps the active controller in controllers[controllerStack.at(-1)].
    // Odoo 11-13: currentController does not exist; probe inner_widget paths.
    // $FlowFixMe[prop-missing]
    const manager = root.action_manager;
    // $FlowFixMe[prop-missing]
    let widget = manager?.currentController?.widget ?? manager?.controllers?.[manager.controllerStack?.at(-1)]?.widget;
    if (!widget?.model?.localData || typeof widget.handle !== 'string') {
      widget = findLegacyFormController(root);
    }
    if (!widget?.model?.localData || typeof widget.handle !== 'string') {
      // Odoo 15: the legacy controller lives behind a ViewAdapter of the OWL action container
      for (const owlRoot of getOwlRoots()) {
        widget = findOwlFormRoot(owlRoot, 0, true);
        if (widget) break;
      }
    }
    if (widget?.model && typeof widget.handle === 'string') {
      return {
        read: fields => {
          // $FlowFixMe[prop-missing]
          const localRecord = widget.model.localData?.[widget.handle];
          // Unsaved edits live in '_changes'
          // $FlowFixMe[prop-missing]
          const data: {[string]: mixed} = {...localRecord?.data, ...localRecord?._changes};
          const result: {[string]: mixed} = {};
          for (const f of fields) {
            result[f] = data[f];
          }
          return result;
        },
        save: async () => {
          // FormController.saveRecord() persists the record to the server.
          // It takes no arguments and uses its own this.handle internally.
          // Returns a jQuery Deferred in Odoo 11-14, a Promise in 15.
          // $FlowFixMe[prop-missing]
          if (typeof widget.saveRecord === 'function') {
            // $FlowFixMe[prop-missing]
            const result: mixed = widget.saveRecord();
            // $FlowFixMe[prop-missing]
            if (result !== null && result !== undefined && typeof result.then === 'function') {
              // $FlowFixMe[incompatible-call]
              await result;
            }
          }
        },
        update: async (changes, context) => {
          // Switch to edit mode if the form is currently read-only.
          // Odoo 11-13 uses mode 'view'; Odoo 14-15 uses 'readonly'.
          // trigger_up('field_changed') is a no-op unless in edit mode.
          // $FlowFixMe[prop-missing]
          const currentMode: mixed = widget.mode;
          if (
            (currentMode === 'readonly' || currentMode === 'read' || currentMode === 'view') &&
            typeof widget.setMode === 'function'
          ) {
            // $FlowFixMe[prop-missing]
            const modeResult: mixed = widget.setMode('edit');
            // setMode may return a jQuery Deferred or Promise in some versions
            // $FlowFixMe[prop-missing]
            if (modeResult !== null && modeResult !== undefined && typeof modeResult.then === 'function') {
              // $FlowFixMe[incompatible-call]
              await modeResult;
            }
            // Let the renderer finish applying the mode change
            await new Promise(resolve => setTimeout(resolve, 100));
          } else if (currentMode === 'readonly') {
            // Odoo 14 exposes the Edit button, but no setMode method on its controller.
            const editButton = document.querySelector('.o_form_button_edit');
            if (editButton instanceof HTMLElement) editButton.click();
            await new Promise(resolve => setTimeout(resolve, 100));
          }
          // $FlowFixMe[prop-missing]
          const localRecord = widget.model.localData?.[widget.handle];
          // $FlowFixMe[prop-missing]
          const fields: {[string]: FieldDef} = localRecord?.fields ?? {};
          const enriched = await enrichMany2oneValues(fields, changes, context);
          widget.trigger_up('field_changed', {
            dataPointID: widget.handle,
            changes: enriched,
            force_save: false,
          });
        },
      };
    }
  } catch (_e) {
    // not legacy or unavailable
  }

  return null;
}
