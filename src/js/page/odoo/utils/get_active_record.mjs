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
  const activeProps = getOdooRoot()?.actionService?.currentController?.props;
  return Number(typeof activeProps !== 'undefined' ? activeProps.resId : getUrlInfo('hash', 'id'));
}
