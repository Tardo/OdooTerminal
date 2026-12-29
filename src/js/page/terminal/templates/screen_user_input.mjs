// @flow strict
// Copyright  Alexandre Díaz <dev@redneboa.es>
// License MIT (https://opensource.org/license/mit).

import i18n from 'i18next';
import renderIcon from './icon';

export default function (): string {
  return `<div class='terminal-user-input'>
    <span class='terminal-prompt-chevron' aria-hidden='true'>❯</span>
    <div class='terminal-prompt-container terminal-prompt-interactive d-none hidden'></div>
    <div class='rich-input'>
      <input type='edit' id='terminal_shadow_input' autocomplete='off-term-shadow' spellcheck="false" autocapitalize="off" readonly='readonly'/>
      <input type='edit' id='terminal_input' autocomplete='off' spellcheck="false" autocapitalize="off" />
      <textarea id='terminal_input_multi' autocomplete="off" autocorrect="off" autocapitalize="off" spellcheck="false" rows="8" wrap="off" aria-label="TRASH"></textarea>
      <div id="terminal_input_multi_info">Press 'CTRL + &lt;Intro&gt;' to execute.</div>
    </div>
    <div class='terminal-ai-attach-zone'>
      <button id='terminal_ai_attach_btn' class='terminal-ai-attach-btn' type='button' title='${i18n.t('terminal.tooltip.attachFile', 'Attach file')}'>
        ${renderIcon('fa-paperclip')}
      </button>
    </div>
  </div>`;
}
