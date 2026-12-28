// @flow strict
// Copyright  Alexandre Díaz <dev@redneboa.es>
// License MIT (https://opensource.org/license/mit).

import getOdooRoot from './get_odoo_root';
import getUrlInfo from './get_url_info';
import getActiveModalInfo from './get_active_modal_info';

/**
 * Model of the record currently displayed (active dialog first, then the
 * current action controller, then the url hash). Used by '$RMOD'.
 */
export function getActiveModel(): string | void {
  const modalInfo = getActiveModalInfo();
  if (modalInfo) {
    return modalInfo.model;
  }
  const activeProps = getOdooRoot()?.actionService?.currentController?.props;
  return typeof activeProps !== 'undefined' ? activeProps.resModel : getUrlInfo('hash', 'model');
}

/**
 * Id of the record currently displayed (active dialog first, then the
 * current action controller, then the url hash). Used by '$RID'.
 */
export function getActiveId(): number | void {
  const modalInfo = getActiveModalInfo();
  if (modalInfo) {
    return modalInfo.id;
  }
  const controller = getOdooRoot()?.actionService?.currentController;
  const activeProps = controller?.props;
  if (typeof activeProps === 'undefined') {
    return Number(getUrlInfo('hash', 'id'));
  }
  // 'props.resId' is the record the view was opened with: the pager and the 'New' button don't update it
  const isForm = activeProps.type === 'form';
  let resId = controller?.currentState?.resId; // Odoo 18+
  if (typeof resId === 'undefined') {
    // Odoo 16-17: the form keeps the url hash updated, without 'id' on new records
    const isHashForm =
      isForm && getUrlInfo('hash', 'view_type') === 'form' && getUrlInfo('hash', 'model') === activeProps.resModel;
    resId = isHashForm ? getUrlInfo('hash', 'id') ?? 0 : activeProps.resId;
  }
  // 0 means 'new record', only possible in forms
  return Number(isForm ? resId : resId || undefined);
}
