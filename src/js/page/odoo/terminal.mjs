// @flow strict
// Copyright  Alexandre Díaz <dev@redneboa.es>
// License MIT (https://opensource.org/license/mit).

import i18n from 'i18next';
import logger from '@common/logger';
import Terminal from '@terminal/terminal';
import renderIcon from '@terminal/templates/icon';
import Longpolling from './longpolling';
import searchRead from './orm/search_read';
import ParameterGenerator from './parameter_generator';
import renderWelcome from './templates/welcome';
import getOdooSession from './utils/get_odoo_session';
import {getOdooUserContext} from './utils/get_odoo_user';
import getSessionInfo from './net_utils/get_session_info';
import {getActiveId, getActiveModel} from './utils/get_active_record';
import codeHelpers from './base/helpers';
import cmdAIAgent from '@ai/operations/agent';

// How often (ms) the active record shown in the prompt is refreshed while the terminal is visible
const ACTIVE_RECORD_REFRESH_MS = 1000;

export default class OdooTerminal extends Terminal {
  parameterGenerator: ParameterGenerator;
  longpolling: ?Longpolling;
  #activeRecordTimer: IntervalID | null = null;
  #activeRecordLabel: string | null = null;

  onBusNotification(subscription: string | void, notifications: $ReadOnlyArray<[string, string] | {...}>) {
    const local_now = (new Date()).toLocaleString();
    let section = i18n.t('odoo.longpolling.new', 'New Longpolling Notification:');
    if (typeof subscription !== 'undefined') {
      section = `${subscription}:`;
    }
    const head_msg = `<strong>[${renderIcon('fa-envelope-o')}][${local_now}] ${section}</strong>`;
    if (notifications.constructor === Object) {
      this.screen.print(head_msg);
      this.screen.print(notifications, false);
    } else {
      const l = notifications.length;
      for (let x = 0; x < l; ++x) {
        const notif = notifications[x];
        this.screen.print(head_msg);
        if (notif.constructor === Object) {
          this.screen.print(notif, false);
        } else if (notif instanceof Array) {
          this.screen.print([`Channel ID: ${JSON.stringify(notif[0])}`]);
          this.screen.print(notif[1], false);
        }
      }
    }
  }

  /**
   * @override
   */
  // eslint-disable-next-line no-unused-vars
  async getContext(extra_context: ?{[string]: mixed}): Promise<OdooSessionInfoUserContext> {
    const context = await super.getContext(arguments);
    const sess_user_ctx =
      getOdooSession()?.user_context ?? getOdooUserContext() ?? (await getSessionInfo())?.user_context ?? {};
    return {
      ...sess_user_ctx,
      ...context,
    };
  }

  /**
   * @override
   */
  printWelcomeMessage() {
    this.screen.print(renderWelcome(this.VERSION));
  }

  /**
   * @override
   */
  async start(): Promise<> {
    await super.start();
    await this.execute(codeHelpers, false, true);
  }

  /**
   * @override
   */
  async doShow() {
    await super.doShow();
    this.#startActiveRecordWatch();
  }

  /**
   * @override
   */
  async doHide() {
    this.#stopActiveRecordWatch();
    await super.doHide();
  }

  // Keep the active record ($RMOD / $RID) visible in the prompt, since it is
  // the one used by the commands when 'model'/'id' are omitted.
  #startActiveRecordWatch() {
    this.#refreshActiveRecord();
    if (this.#activeRecordTimer === null) {
      this.#activeRecordTimer = setInterval(() => this.#refreshActiveRecord(), ACTIVE_RECORD_REFRESH_MS);
    }
  }

  #stopActiveRecordWatch() {
    if (this.#activeRecordTimer !== null) {
      clearInterval(this.#activeRecordTimer);
      this.#activeRecordTimer = null;
    }
    // Force the next refresh to repaint the prompt
    this.#activeRecordLabel = null;
  }

  #getActiveRecordLabel(): string {
    try {
      const model = getActiveModel();
      if (typeof model !== 'string' || model === '') {
        return '';
      }
      const id = getActiveId();
      if (typeof id === 'number' && Number.isInteger(id) && id > 0) {
        return `${model} #${id}`;
      }
      if (id === 0) {
        return i18n.t('odoo.activeRecord.new', '{{model}} (new)', {model});
      }
      return model;
    } catch (_err) {
      // The page doesn't expose any record information
      return '';
    }
  }

  #refreshActiveRecord() {
    const label = this.#getActiveRecordLabel();
    // Only touch the prompt when something changed
    if (label !== this.#activeRecordLabel) {
      this.#activeRecordLabel = label;
      this.screen.updateInputInfo({record: label});
    }
  }

  async reloadShell(): Promise<void> {
    await super.reloadShell();
    await this.execute(codeHelpers, false, true);
  }

  /**
   * @override
   */
  onStart() {
    super.onStart();
    this.parameterGenerator = new ParameterGenerator();
    try {
      this.longpolling = new Longpolling(this);
    } catch (err) {
      // This happens if 'bus' module is not installed
      logger.warn('odoo', i18n.t('odoo.longpolling.error.init', "Can't initilize longpolling: "), err);
      this.longpolling = undefined;
    }
  }

  /**
   * @override
   */
  onCoreClick(ev: MouseEvent) {
    super.onCoreClick(ev);
    const target = ev.target;
    if (target instanceof HTMLElement && target.classList.contains('o_terminal_read_bin_field')) {
      this.#onTryReadBinaryField(target);
    }
  }

  /**
   * Replace image/document binary data with a text placeholder before persisting.
   * This prevents re-sending large base64 payloads on every subsequent conversation turn.
   */
  #stripAttachmentData(messages: Array<AIMessage>): Array<AIMessage> {
    return messages.map(msg => {
      if (typeof msg.content === 'string') {
        return msg;
      }
      const stripped: Array<AIContentBlock> = msg.content.map(block => {
        if (block.type === 'image') {
          const placeholder: AIContentBlock = {
            type: 'text',
            text: `[Image attached: ${block.source.media_type}]`,
          };
          return placeholder;
        }
        if (block.type === 'document') {
          const placeholder: AIContentBlock = {
            type: 'text',
            text: `[Document attached: ${block.source.media_type}]`,
          };
          return placeholder;
        }
        return block;
      });
      return {role: msg.role, content: stripped};
    });
  }

  /**
   * @override
   */
  async onAIModeInput(input: string, attachments: Array<AIAttachment>): Promise<> {
    const convId = this.getActiveConvId();
    if (convId === null) {
      return;
    }

    const history: Array<AIMessage> = this.getConvMessages(convId);
    const isFirstMessage = history.length === 0;
    const customSystemPrompt = this.getConvSystemPrompt(convId);

    let updatedHistory: Array<AIMessage>;
    this._setAIWorking(true, convId);
    try {
      // $FlowFixMe[class-object-subtyping]
      updatedHistory = await cmdAIAgent.call(
        this,
        {prompt: input, model: null, timeout: null, max_steps: null, max_verifications: null, initial_messages: history, attachments, custom_system_prompt: customSystemPrompt},
        this.getAIRunCtx(convId),
      );
    } catch (err) {
      if (!(err instanceof Error) || err.name !== 'AbortError') {
        const msg = err instanceof Error ? err.message : String(err);
        this.screen.printError(msg);
      }
      return;
    } finally {
      this._setAIWorking(false);
    }

    this.saveConvMessages(convId, this.#stripAttachmentData(updatedHistory));
    if (isFirstMessage) {
      this.updateConvName(convId, input.slice(0, 40) || i18n.t('terminal.ai.newConversation', 'New conversation'));
    }
  }

  async #onTryReadBinaryField(target: HTMLElement) {
    const {model} = target.dataset;
    const {field} = target.dataset;
    const {id} = target.dataset;

    searchRead(model, [['id', '=', id]], [field], await this.getContext())
      .then(result => {
        if (target.parentNode) {
          target.parentNode.textContent = JSON.stringify(result[0][field]) || '';
        }
      })
      .catch(() => {
        if (target.parentNode) {
          target.parentNode.textContent = i18n.t('odoo.longpolling.error.read', '** Reading Error! **');
        }
      });
  }
}
