// @flow strict
// Copyright  Alexandre Díaz <dev@redneboa.es>
// License MIT (https://opensource.org/license/mit).

import i18n from 'i18next';
import renderIcon from './icon';

export default function (): string {
  return (
    "<div id='terminal' class='o_terminal'>" +
    "<div id='terminal_ai_idle' class='terminal-ai-idle-overlay'>" +
    "<div class='terminal-ai-idle-orb'>" +
    "<div class='terminal-ai-idle-ring terminal-ai-idle-ring-outer'></div>" +
    "<div class='terminal-ai-idle-ring terminal-ai-idle-ring-inner'></div>" +
    renderIcon('fa-magic', 'terminal-ai-idle-icon') +
    "<span class='terminal-ai-idle-spark terminal-ai-idle-spark-1' aria-hidden='true'>✦</span>" +
    "<span class='terminal-ai-idle-spark terminal-ai-idle-spark-2' aria-hidden='true'>✦</span>" +
    "<span class='terminal-ai-idle-spark terminal-ai-idle-spark-3' aria-hidden='true'>✦</span>" +
    "<span class='terminal-ai-idle-spark terminal-ai-idle-spark-4' aria-hidden='true'>✦</span>" +
    "<span class='terminal-ai-idle-spark terminal-ai-idle-spark-5' aria-hidden='true'>✦</span>" +
    "<span class='terminal-ai-idle-spark terminal-ai-idle-spark-6' aria-hidden='true'>✦</span>" +
    "</div>" +
    "</div>" +
    "<div id='terminal_ai_sidebar' class='terminal-ai-sidebar'>" +
    "<div class='terminal-ai-sidebar-header'>" +
    "<div class='terminal-ai-sidebar-title-group'>" +
    "<span class='terminal-ai-sidebar-title'>AI</span>" +
    "<div class='btn btn-sm terminal-ai-sysprompt-btn p-1' role='button' title='" +
    i18n.t('terminal.tooltip.customSystemPrompt', 'Custom system prompt') +
    "'>" +
    renderIcon('fa-sliders') +
    '</div>' +
    "<div class='btn btn-sm terminal-ai-help-btn p-1' role='button' title='" +
    i18n.t('terminal.tooltip.aiTips', 'AI tips') +
    "'>" +
    renderIcon('fa-question-circle') +
    '</div>' +
    '</div>' +
    "<div class='btn btn-sm terminal-ai-new-conv p-1' role='button' title='" +
    i18n.t('terminal.tooltip.newConversation', 'New conversation') +
    "'>" +
    renderIcon('fa-plus') +
    '</div>' +
    '</div>' +
    "<div id='terminal_ai_sysprompt_panel' class='terminal-ai-sysprompt-panel'>" +
    "<div class='terminal-ai-sysprompt-label'></div>" +
    "<textarea id='terminal_ai_sysprompt' class='terminal-ai-sysprompt-textarea' rows='6'></textarea>" +
    '</div>' +
    "<div id='terminal_ai_help_popup' class='terminal-ai-help-popup'></div>" +
    "<div class='terminal-ai-untrusted' role='alert' hidden>" +
    "<span class='terminal-ai-untrusted-text'></span>" +
    "<button class='terminal-ai-untrusted-options'>" +
    i18n.t('terminal.ai.untrusted.openOptions', 'Open the extension options') +
    '</button>' +
    '</div>' +
    "<div class='terminal-ai-model-selector'>" +
    "<select id='terminal_ai_provider_select' class='terminal-ai-model-select'>" +
    "<option value=''>-- No provider --</option>" +
    '</select>' +
    "<div class='terminal-ai-model-row'>" +
    "<select id='terminal_ai_model_select' class='terminal-ai-model-select' disabled>" +
    "<option value=''>-- No model --</option>" +
    '</select>' +
    "<div class='terminal-ai-reasoning'>" +
    "<div id='terminal_ai_reasoning_btn' class='btn btn-sm terminal-ai-reasoning-btn p-1' role='button' title='" +
    i18n.t(
      'terminal.tooltip.aiReasoning',
      'Reasoning effort for "thinking" models (openai provider only). "Off" asks local OpenAI-compatible servers to skip chain-of-thought.',
    ) +
    "'>" +
    renderIcon('fa-tachometer') +
    "<span class='terminal-ai-reasoning-btn-label'></span>" +
    '</div>' +
    "<div id='terminal_ai_reasoning_menu' class='terminal-ai-reasoning-menu'>" +
    `<div class='terminal-ai-reasoning-menu-item' data-value=''>${i18n.t('terminal.ai.reasoning.default', '-- Reasoning --')}</div>` +
    `<div class='terminal-ai-reasoning-menu-item' data-value='off'>${i18n.t('terminal.ai.reasoning.off', 'Reasoning: Off')}</div>` +
    `<div class='terminal-ai-reasoning-menu-item' data-value='low'>${i18n.t('terminal.ai.reasoning.low', 'Reasoning: Low')}</div>` +
    `<div class='terminal-ai-reasoning-menu-item' data-value='medium'>${i18n.t('terminal.ai.reasoning.medium', 'Reasoning: Medium')}</div>` +
    `<div class='terminal-ai-reasoning-menu-item' data-value='high'>${i18n.t('terminal.ai.reasoning.high', 'Reasoning: High')}</div>` +
    '</div>' +
    '</div>' +
    '</div>' +
    '</div>' +
    "<div id='terminal_ai_conv_list' class='terminal-ai-conv-list'></div>" +
    '</div>' +
    "<div class='terminal-header'>" +
    "<div class='terminal-header-info'>" +
    "<div class='terminal-prompt-container'><span id='terminal-prompt-main' class='terminal-prompt'></span></div>" +
    "<div class='terminal-prompt-record-container d-none hidden'><span id='terminal-prompt-info-record'></span></div>" +
    "<div class='terminal-prompt-container terminal-prompt-info'><span id='terminal-prompt-info-version' class='terminal-prompt-info'></span></div>" +
    "<div class='terminal-prompt-container terminal-prompt-host-container'><span id='terminal-prompt-info-host' class='terminal-prompt'></span></div>" +
    '</div>' +
    "<div class='terminal-screen-info-zone'>" +
    "<span class='terminal-screen-running-cmds' id='terminal_running_cmd_count'></span>" +
    "<div class='btn btn-sm btn-dark terminal-screen-icon-debug p-2' role='button' title='" +
    i18n.t('terminal.tooltip.debug', 'Toggle debug mode') +
    "'>" +
    renderIcon('fa-bug') +
    '</div>' +
    "<div class='btn btn-sm btn-dark border-warning mr-5 me-5 terminal-screen-icon-reload-shell p-2' role='button' title='" +
    i18n.t('terminal.tooltip.reloadShell', 'Reload Shell') +
    "'>" +
    renderIcon('fa-refresh') +
    '</div>' +
    "<div class='btn btn-sm btn-dark terminal-screen-icon-maximize p-2 rounded-left' role='button' title='" +
    i18n.t('terminal.tooltip.maximize', 'Maximize') +
    "'>" +
    renderIcon('fa-window-maximize') +
    '</div>' +
    "<div class='btn btn-sm btn-dark terminal-screen-icon-pin p-2 rounded-0' role='button' title='" +
    i18n.t('terminal.tooltip.pin', 'Pin') +
    "'>" +
    renderIcon('fa-map-pin') +
    '</div>' +
    "<div class='btn btn-sm btn-dark terminal-multiline p-2 rounded-0' role='button' title='" +
    i18n.t('terminal.tooltip.multiLine', 'Multi-line') +
    "'>" +
    renderIcon('fa-code') +
    '</div>' +
    "<div class='btn btn-sm btn-dark terminal-screen-icon-ai-mode p-2 rounded-right' role='button' title='" +
    i18n.t('terminal.tooltip.aiMode', 'AI Mode') +
    "'>" +
    "<span class='terminal-ai-btn-sparkle' aria-hidden='true'>✦</span>" +
    "<span class='terminal-ai-btn-sparkle' aria-hidden='true'>✦</span>" +
    "<span class='terminal-ai-btn-sparkle' aria-hidden='true'>✦</span>" +
    renderIcon('fa-magic') +
    '</div>' +
    '</div>' +
    '</div>' +
    '</div>'
  );
}
