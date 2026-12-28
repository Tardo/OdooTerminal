// @flow strict
// Copyright  Alexandre Díaz <dev@redneboa.es>
// License MIT (https://opensource.org/license/mit).

import getOdooRoot from './get_odoo_root';

export type ActiveModalInfo = {model: string, id: number | void};

// Odoo 16+: dialogs are rendered via DialogWrapper near the top of the OWL
// component tree. DialogWrapper receives { subComponent, subProps } where
// subProps contains the original dialog props (resModel, resId).
// The views behind the dialog have the same props: only components rendered
// inside 'dialog_el' are valid.
// $FlowFixMe[unclear-type]
function findInOwlTree(component: Object | null, dialog_el: Element, depth: number): ActiveModalInfo | null {
  if (!component || depth > 10) {
    return null;
  }
  // $FlowFixMe[prop-missing]
  const props = component.props;
  // DialogWrapper pattern
  const info = typeof props?.resModel === 'string' ? props : props?.subProps;
  // $FlowFixMe[prop-missing]
  if (typeof info?.resModel === 'string' && dialog_el.contains(component.__owl__?.firstNode?.() ?? null)) {
    return {model: info.resModel, id: info.resId};
  }
  // $FlowFixMe[prop-missing]
  const children = component.__owl__?.children ?? {};
  for (const child of Object.values(children)) {
    // $FlowFixMe[prop-missing]
    const result = findInOwlTree(child?.component ?? null, dialog_el, depth + 1);
    if (result) {
      return result;
    }
  }
  return null;
}

function getOwlDialogInfo(): ActiveModalInfo | null {
  try {
    // Odoo 16: the root service is a legacy adapter without the OWL tree
    const root = odoo?.__WOWL_DEBUG__?.root ?? getOdooRoot();
    // The last one is on top
    for (const dialog_el of [...document.querySelectorAll('.o_dialog')].reverse()) {
      const info = findInOwlTree(root, dialog_el, 0);
      if (info) {
        return info;
      }
    }
  } catch (_err) {
    // not available
  }
  return null;
}

// Odoo 14: action_manager.currentDialogController holds the active dialog's
// controller object { widget: FormController, dialog: Dialog, ... }.
// FormController exposes modelName; res_id comes from BasicModel.localData[handle]
// (BasicModel has no public get() — only the internal __get).
function getLegacyDialogInfo(): ActiveModalInfo | null {
  try {
    const root = getOdooRoot();
    // $FlowFixMe[prop-missing]
    const widget = root.action_manager?.currentDialogController?.widget;
    if (!widget) {
      return null;
    }
    // $FlowFixMe[prop-missing]
    const model: mixed = widget.modelName;
    if (typeof model !== 'string') {
      return null;
    }
    // $FlowFixMe[prop-missing]
    const record = widget.model?.localData?.[widget.handle];
    // $FlowFixMe[prop-missing]
    const resId: mixed = record?.res_id ?? widget.initialState?.res_id;
    return {model, id: typeof resId === 'number' ? resId : undefined};
  } catch (_err) {
    // not available
  }
  return null;
}

export default function (): ActiveModalInfo | null {
  return getOwlDialogInfo() ?? getLegacyDialogInfo();
}
