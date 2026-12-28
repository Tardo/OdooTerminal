// @flow strict
// Copyright  Alexandre Díaz <dev@redneboa.es>
// License MIT (https://opensource.org/license/mit).

import i18n from 'i18next';
import logger from '@common/logger';
import processKeybind from '@common/utils/process_keybind';
import {SETTING_DEFAULTS} from '@common/constants';
import Shell from './shell';
import ElementNotFoundError from './exceptions/element_not_found_error';
import UnknownCommandError from '@tardo/trash/exceptions/unknown_command_error';
import InvalidCommandDefintionError from '@tardo/trash/exceptions/invalid_command_definition_error';
import isEmpty from '@tardo/trash/utils/is_empty';
import CommandAssistant from './core/command_assistant';
import Screen from './core/screen';
import {getStorageItem as getStorageLocalItem, setStorageItem as setStorageLocalItem, removeStorageItem as removeStorageLocalItem} from './core/storage/local';
import {
  getStorageItem as getStorageSessionItem,
  removeStorageItem as removeStorageSessionItem,
  setStorageItem as setStorageSessionItem,
} from './core/storage/session';
import renderTerminal from './templates/terminal';
import renderAIConvItem from './templates/ai_conv_item';
import renderBusyTooltip from './templates/busy_tooltip';
import renderWelcome from './templates/welcome';
import renderWatchdog from './templates/watchdog';
import renderWatchdogHistoryItem from './templates/watchdog_history_item';
import {setWatchdogStimulusHandler, setWatchdogStimulusEnabled} from '@ai/watchdog/stimuli';
import type {WatchdogStimulus} from '@ai/watchdog/stimuli';
import {runWatchdogConsult} from '@ai/watchdog/consult';
import keyCode from './utils/keycode';
import parseHTML from './utils/parse_html';
import postMessage from '@common/utils/post_message';
import file2attachment from './utils/file2attachment';
import elementPicker from './utils/element_picker';
import captureScreenshot from '@ai/utils/capture_screenshot';
import listModels from '@ai/utils/list_models';
import {Mutex} from 'async-mutex';
import {aiState} from '@ai/state';
import type {EvalOptions} from '@tardo/trash/vmachine';
import type {JobMetaInfo} from './shell';
import type {ExtensionSettings} from '@common/constants';
import type {CMDAssistantOption} from './core/command_assistant';
import type {ArgInfo} from '@tardo/trash/interpreter';
export type TerminalOptions = {
  ...ExtensionSettings,
};

//
export type MessageListenerData = {[string]: mixed};
export type MessageListenerCallback = (data: MessageListenerData) => Promise<mixed>;

const ALLOWED_FUNCS = ['eprint', 'print', 'printError', 'printTable', 'updateInputInfo', 'showQuestion', 'clean', 'printLive'];
const ALLOWED_SILENT_FUNCS = ['updateInputInfo', 'showQuestion', 'clean'];
// Delay before recomputing assistant options while typing, so holding a key
// (e.g. backspace) doesn't reparse/rerender on every repeated keystroke.
const ASSISTANT_OPTIONS_DEBOUNCE_MS = 80;
// Bubble history is in-memory only (cleared on reload) — a hard cap just guards against an
// unbounded array on a long session, not a UX limit anyone is expected to hit by scrolling.
const WATCHDOG_HISTORY_MAX = 20;

const dummyCall = () => {
  // Do nothing
};
const dummyLive = () => ({update: dummyCall, el: document.createElement('span')});
export const ScreenCommandHandler = {
  get(target: {[string]: mixed}, prop: mixed): mixed {
    if (typeof prop !== 'string') {
      // $FlowFixMe[incompatible-type]
      return target[prop];
    }
    const ref = target[prop];
    if (typeof ref === 'function' && ALLOWED_FUNCS.includes(prop)) {
      // $FlowFixMe[incompatible-use]
      return ref.bind(target);
    }
    return target[prop];
  },
};
export const ScreenCommandSilentHandler = {
  get(target: {[string]: mixed}, prop: mixed): mixed {
    if (typeof prop !== 'string') {
      // $FlowFixMe[incompatible-type]
      return target[prop];
    }
    const ref = target[prop];
    if (typeof ref === 'function' && ALLOWED_FUNCS.includes(prop)) {
      // $FlowFixMe[incompatible-use]
      if (!ALLOWED_SILENT_FUNCS.includes(prop)) {
        return prop === 'printLive' ? dummyLive : dummyCall;
      }
      // $FlowFixMe[incompatible-use]
      return ref.bind(target);
    }
    return target[prop];
  },
};

export default class Terminal {
  VERSION = '16.0.0';

  userContext: {[string]: mixed} = {};

  screen: Screen;
  el: HTMLElement;
  runningCmdCount_el: HTMLElement;
  busyTooltip_el: HTMLElement | void;
  _isAIWorking: boolean = false;

  #shell: Shell;

  #config: TerminalOptions = {...SETTING_DEFAULTS};

  #rawTerminalTemplate: string = renderTerminal();

  #inputHistory: Array<string> = [];
  #searchHistoryQuery: string = '';
  #searchHistoryIter = 0;

  #hasExecInitCmds = false;

  #observer: MutationObserver;

  #commandAssistant: CommandAssistant;
  #assistantOptions: Array<CMDAssistantOption>;
  #assistantOptionsTotalCount = 0;
  #assistantEditingArg: ArgInfo | void;
  #selAssistanOption: number = -1;

  #wasStart = false;
  #wasLoaded = false;

  #messageListeners: {[string]: Array<MessageListenerCallback>} = {};

  #boundDisableModalFocusTrap: () => void;

  #mutexAvailableOptions: AMutex = new Mutex();
  #assistantOptionsDebounceTimer: TimeoutID | null = null;
  #assistantOptionsTrailingPending: boolean = false;

  #isAIMode: boolean = false;
  #isTrustedSite: boolean = false;
  // Installed by the AI agent for the duration of a run so unsafe commands are
  // confirmed at their real invocation point (see Shell/VMachine wiring). Null
  // for manual/init execution, which runs unsafe commands without prompting
  // (the user typing them is the confirmation).
  #unsafeCmdGuard: ?(cmdName: string, cmdRaw: string) => Promise<boolean> = null;
  #activeConvId: string | null = null;
  // The conversation the in-flight agent run (if any) actually belongs to — fixed for the
  // run's whole duration, unlike #activeConvId which changes as the user navigates. Only
  // one run can be in flight at a time (see #onKeyEnter's _isAIWorking guard), so this is
  // the single source of truth for "which conversation is busy" (#isConvBusy) regardless of
  // which conversation happens to be on screen.
  #runningConvId: string | null = null;
  // MCP server usage is confirmed once per conversation, not once per agent step/invocation
  // (a conversation spans several 'ai agent' calls via initial_messages) — keyed by conversation
  // id so switching conversations re-prompts, but continuing one does not. In-memory only: it
  // does not survive a page reload, which is an acceptable, safer default (no silent cross-session trust).
  #mcpConfirmedServers: Map<string, Set<string>> = new Map();
  // Detached, unmounted Screen instances that keep receiving agent output for a
  // conversation the user has switched away from mid-run, so a background run's
  // messages land in its own conversation instead of whichever one is on screen
  // (see getAIRunCtx). Seeded from terminal_ai_screen_<id> on divergence and
  // merged back into the live screen when the user switches back to it.
  #bgAIScreens: Map<string, Screen> = new Map();
  // Most recent printLive() element per conversation (the agent's "Thinking... (Xs)" ticker),
  // so #saveCurrentScreenSnapshot can detach it before serializing — see the comment there.
  // Superseded automatically each time a new one is created and cleared when the run ends.
  #activeLiveEls: Map<string, HTMLElement> = new Map();
  #aiConvList_el: HTMLElement | void;
  #aiProviderSelect_el: HTMLSelectElement | void;
  #aiModelSelect_el: HTMLSelectElement | void;
  #aiReasoningBtn_el: HTMLElement | void;
  #aiReasoningMenu_el: HTMLElement | void;
  #aiModelsLoadedProvider: string | null = null;
  #aiModelFetchController: AbortController | void;
  #aiHelpPopup_el: HTMLElement | void;
  #aiSyspromptPanel_el: HTMLElement | void;
  #aiSyspromptTextarea_el: HTMLTextAreaElement | void;
  #aiInputHistory: Array<string> = [];
  #pendingAttachments: Array<AIAttachment> = [];

  // AI Watchdog mode: opt-in, off by default. Local heuristics (see @ai/watchdog/stimuli) decide
  // when something happened; every stimulus fires a one-shot, tool-less consult
  // (see @ai/watchdog/consult) automatically — clicking the watchdog never calls the AI itself,
  // and its notes are never registered into the terminal/agent conversation: clicking just
  // expands the bubble in place to show the watchdog's own message history (#watchdogHistory),
  // fully independent of any AI-mode conversation/history.
  #isWatchdogMode: boolean = false;
  #watchdog_el: HTMLElement | void;
  #watchdogDismissTimer: TimeoutID | null = null;
  #watchdogHistory: Array<{stim: WatchdogStimulus, text: string}> = [];
  #watchdogExpanded: boolean = false;
  #watchdogBusy: boolean = false;

  constructor() {
    // $FlowFixMe[method-unbinding]
    this.#boundDisableModalFocusTrap = this.#disableModalFocusTrap.bind(this);
    this.#shell = new Shell({
      invokeExternalCommand: meta => this.#invokeExternalCommand(meta),
      confirmUnsafe: (name, raw) => (this.#unsafeCmdGuard ? this.#unsafeCmdGuard(name, raw) : Promise.resolve(true)),
      onStartCommand: () => this.#updateJobsInfo(),
      onTimeoutCommand: () => this.#updateJobsInfo(),
      onFinishCommand: () => this.#updateJobsInfo(),
      commandTimeout: 30000,
    });
    this.screen = new Screen({
      username: i18n.t('terminal.unregisteredUser','Unregistered User'),
      host: window.location.host,
    });

    // Cached content
    const cachedScreen = getStorageSessionItem('terminal_screen');
    if (typeof cachedScreen === 'undefined') {
      if (!getStorageSessionItem('terminal_ai_mode', false)) {
        this.printWelcomeMessage();
        this.screen.print('');
      }
    } else {
      this.screen.print(cachedScreen);
      // RequestAnimationFrame(() => this.screen.scrollDown());
    }
    const cachedHistory = getStorageSessionItem('terminal_history');
    if (typeof cachedHistory !== 'undefined') {
      this.#inputHistory = cachedHistory;
      this.#searchHistoryIter = this.#inputHistory.length;
    }

    this.createTerminal();
  }

  /**
   * Wires every listener that lives on `this.el`'s subtree. Called from init() on first load,
   * and again from #injectTerminal() whenever `this.el` is no longer connected to the document
   * and gets replaced — otherwise the old listeners stay attached to the discarded node and
   * every toolbar button (debug included) silently stops responding. See #bindScreen() for the
   * matching re-bind of the screen widget itself.
   */
  #bindElListeners() {
    // $FlowFixMe[method-unbinding]
    this.el.querySelector('.terminal-screen-icon-maximize')?.addEventListener('click', this.#onClickToggleMaximize.bind(this));
    // $FlowFixMe[method-unbinding]
    this.el.querySelector('.terminal-screen-icon-pin')?.addEventListener('click', this.#onClickToggleScreenPin.bind(this));
    // $FlowFixMe[method-unbinding]
    this.el.querySelector('.terminal-multiline')?.addEventListener('click', this.#onClickToggleMultiline.bind(this));
    // $FlowFixMe[method-unbinding]
    this.el.querySelector('.terminal-screen-icon-reload-shell')?.addEventListener('click', this.#onClickReloadShell.bind(this));
    const debugBtn = this.el.querySelector('.terminal-screen-icon-debug');
    // $FlowFixMe[method-unbinding]
    debugBtn?.addEventListener('click', this.#onClickToggleDebug.bind(this));
    if (debugBtn instanceof HTMLElement) {
      const curDebug = new URLSearchParams(window.location.search).get('debug');
      if (curDebug === '1' || curDebug === 'assets') {
        debugBtn.classList.add('active');
      }
      if (curDebug === 'assets') {
        debugBtn.classList.add('active-assets');
      }
    }
    // $FlowFixMe[method-unbinding]
    this.el.querySelector('.terminal-screen-icon-ai-mode')?.addEventListener('click', this.#onClickToggleAIMode.bind(this));
    // $FlowFixMe[method-unbinding]
    this.el.querySelector('.terminal-ai-new-conv')?.addEventListener('click', this.#onClickNewAIConv.bind(this));
    // $FlowFixMe[method-unbinding]
    this.el.querySelector('.terminal-ai-sysprompt-btn')?.addEventListener('click', this.#onClickToggleSyspromptPanel.bind(this));
    // $FlowFixMe[method-unbinding]
    this.el.querySelector('.terminal-ai-help-btn')?.addEventListener('click', this.#onClickAIHelp.bind(this));
    // $FlowFixMe[method-unbinding]
    this.el.querySelector('#terminal_ai_conv_list')?.addEventListener('click', this.#onClickAIConvList.bind(this));
    // Custom Events
    // $FlowFixMe[method-unbinding]
    this.el.addEventListener('toggle', this.#onTerminalToggle.bind(this));

    this.el.querySelector('.terminal-ai-untrusted-options')?.addEventListener('click', () => {
      postMessage('ODOO_TERM_OPEN_OPTIONS', {});
    });

    // AI sidebar state
    const aiConvListEl = this.el.querySelector('#terminal_ai_conv_list');
    if (aiConvListEl instanceof HTMLElement) {
      this.#aiConvList_el = aiConvListEl;
    }
    const aiProviderSelectEl = this.el.querySelector('#terminal_ai_provider_select');
    if (aiProviderSelectEl instanceof HTMLSelectElement) {
      this.#aiProviderSelect_el = aiProviderSelectEl;
      // $FlowFixMe[method-unbinding]
      aiProviderSelectEl.addEventListener('change', this.#onChangeAIProvider.bind(this));
    }
    const aiModelSelectEl = this.el.querySelector('#terminal_ai_model_select');
    if (aiModelSelectEl instanceof HTMLSelectElement) {
      this.#aiModelSelect_el = aiModelSelectEl;
      // $FlowFixMe[method-unbinding]
      aiModelSelectEl.addEventListener('change', this.#onChangeAIModel.bind(this));
    }
    const aiReasoningBtnEl = this.el.querySelector('#terminal_ai_reasoning_btn');
    const aiReasoningMenuEl = this.el.querySelector('#terminal_ai_reasoning_menu');
    if (aiReasoningBtnEl instanceof HTMLElement && aiReasoningMenuEl instanceof HTMLElement) {
      this.#aiReasoningBtn_el = aiReasoningBtnEl;
      this.#aiReasoningMenu_el = aiReasoningMenuEl;
      // $FlowFixMe[method-unbinding]
      aiReasoningBtnEl.addEventListener('click', this.#onClickToggleReasoningMenu.bind(this));
      // $FlowFixMe[method-unbinding]
      aiReasoningMenuEl.addEventListener('click', this.#onClickReasoningMenuItem.bind(this));
      const storedReasoning: mixed = getStorageLocalItem('terminal_ai_reasoning', null);
      this.#setAIReasoning(typeof storedReasoning === 'string' ? storedReasoning : '');
    }
    const aiHelpPopupEl = this.el.querySelector('#terminal_ai_help_popup');
    if (aiHelpPopupEl instanceof HTMLElement) {
      this.#aiHelpPopup_el = aiHelpPopupEl;
    }
    const aiSyspromptPanelEl = this.el.querySelector('#terminal_ai_sysprompt_panel');
    if (aiSyspromptPanelEl instanceof HTMLElement) {
      this.#aiSyspromptPanel_el = aiSyspromptPanelEl;
      const label = aiSyspromptPanelEl.querySelector('.terminal-ai-sysprompt-label');
      if (label) {
        label.textContent = i18n.t('terminal.ai.sysprompt.label', 'Custom instructions');
      }
    }
    const aiSyspromptTextareaEl = this.el.querySelector('#terminal_ai_sysprompt');
    if (aiSyspromptTextareaEl instanceof HTMLTextAreaElement) {
      this.#aiSyspromptTextarea_el = aiSyspromptTextareaEl;
      aiSyspromptTextareaEl.placeholder = i18n.t('terminal.ai.sysprompt.placeholder', 'Extra instructions for the AI in this conversation...');
      // $FlowFixMe[method-unbinding]
      aiSyspromptTextareaEl.addEventListener('input', this.#onInputSysprompt.bind(this));
    }
    this.#populateAIProviderSelector();
  }

  init(settings: TerminalOptions) {
    this.#applySettings(settings);
    this.#wasLoaded = true;
    if (this.#config.pinned) {
      this.doShow();
      const elm = this.el.querySelector('.terminal-screen-icon-pin');
      if (elm) {
        elm.classList.remove('btn-dark');
        elm.classList.add('btn-light');
      }
    }
    if (this.#config.maximized) {
      this.el.classList.add('term-maximized');
      const elm = this.el.querySelector('.terminal-screen-icon-maximize');
      if (elm) {
        elm.classList.remove('btn-dark');
        elm.classList.add('btn-light');
      }
    }
    if (this.#config.multiline) {
      const elm = this.el.querySelector('.terminal-multiline');
      if (elm) {
        elm.classList.remove('btn-dark');
        elm.classList.add('btn-light');
      }
    }

    this.#applyTheme();

    // Local storage (not session): an "activate for this instance" preference should survive
    // closing the browser, not just the tab — local storage is already origin-scoped, i.e.
    // naturally per Odoo instance, same as terminal_ai_active_provider/terminal_watchdog_model
    // below. Falls back to the extension-wide Options page default (#config.watchdog_enabled)
    // the first time this instance is seen; once the user runs "watchdog" here, that explicit
    // local choice wins from then on, same precedence as ai_models vs terminal_ai_active_provider.
    const storedWatchdogMode: mixed = getStorageLocalItem('terminal_watchdog_mode', null);
    this.#isWatchdogMode = storedWatchdogMode === null ? Boolean(this.#config.watchdog_enabled) : Boolean(storedWatchdogMode);
    this.#watchdog_el?.classList.toggle('terminal-watchdog-active', this.#isWatchdogMode);
    // $FlowFixMe[method-unbinding]
    setWatchdogStimulusHandler(this.#onWatchdogStimulus.bind(this));
    setWatchdogStimulusEnabled(this.#isWatchdogMode);

    // $FlowFixMe[method-unbinding]
    window.addEventListener('message', this.#onWindowMessage.bind(this), false);
    // $FlowFixMe[method-unbinding]
    window.addEventListener('keydown', this.#onCoreKeyDown.bind(this));
    // $FlowFixMe[method-unbinding]
    window.addEventListener('click', this.onCoreClick.bind(this));
    // $FlowFixMe[method-unbinding]
    window.addEventListener('beforeunload', this.#onCoreBeforeUnload.bind(this), true);
    // $FlowFixMe[method-unbinding]
    this.addMessageListener('ODOO_TERM_TRUST_RESULT', this.#onTrustResult.bind(this));
    // The user may come back from adding the site in the options page
    window.addEventListener('focus', () => {
      if (this.#isAIMode && !this.#isTrustedSite) {
        postMessage('ODOO_TERM_TRUST_CHECK', {});
      }
    });
    this.#bindElListeners();
    this.#isAIMode = getStorageSessionItem('terminal_ai_mode', false);
    this.#activeConvId = getStorageSessionItem('terminal_ai_active_conv', null);
    if (this.#isAIMode) {
      this.el.classList.add('terminal-ai-mode');
      const aiModeBtn = this.el.querySelector('.terminal-screen-icon-ai-mode');
      if (aiModeBtn) {
        aiModeBtn.classList.remove('btn-dark');
        aiModeBtn.classList.add('btn-light');
      }
      if (this.#activeConvId !== null) {
        this.#loadAIHistory(this.#activeConvId);
      }
      this.#renderAIConvList();
      this.#syncSyspromptPanel();
      this.#syncAIRunSettingsForConv(this.#activeConvId);
      this.#checkTrustedSite();
    }
    this.#updateAIIdleEffect();

    if (!isEmpty(this.#config.init_cmds)) {
      this.#wakeUp();
    }
  }

  /**
   * This is necessary to prevent terminal issues in Odoo EE
   */
  #initGuard() {
    if (typeof this.#observer === 'undefined' && document.body) {
      const target = document.body;
      this.#observer = new MutationObserver(() => {
        this.#injectTerminal();
      });
      this.#observer.observe(target, {childList: true});
    }
  }

  #injectTerminal(): void {
    const terms_elms = document.body?.querySelectorAll('.o_terminal:not(:first-child)') ?? [];
    if (terms_elms.length > 1) {
      // Remove extra terminals
      terms_elms.forEach(elm => elm.remove());
    } else if (terms_elms.length === 0 && !this.el?.isConnected) {
      // The `:not(:first-child)` selector above misses the live terminal when it happens to sit
      // first among body's children — guarding on isConnected keeps that case from being treated
      // as "terminal gone" and spawning a second, unbound one alongside the still-working original.
      this.el = parseHTML(this.#rawTerminalTemplate);
      document.body?.append(this.el);
      if (this.#wasLoaded) {
        this.#bindElListeners();
        if (this.#wasStart) {
          this.#bindScreen();
        }
      }
    }
    const existing_tooltip = document.getElementById('terminal_busy_tooltip');
    if (!existing_tooltip) {
      const body = document.body;
      if (body) {
        const tooltip_el = parseHTML(renderBusyTooltip());
        body.append(tooltip_el);
        this.busyTooltip_el = tooltip_el;
      }
    } else if (existing_tooltip instanceof HTMLElement) {
      this.busyTooltip_el = existing_tooltip;
    }
    const existing_watchdog = document.getElementById('terminal_watchdog');
    if (!existing_watchdog) {
      const body = document.body;
      if (body) {
        const watchdog_el = parseHTML(renderWatchdog());
        body.append(watchdog_el);
        this.#watchdog_el = watchdog_el;
        // $FlowFixMe[method-unbinding]
        watchdog_el.addEventListener('click', this.#onClickWatchdog.bind(this));
      }
    } else if (existing_watchdog instanceof HTMLElement) {
      this.#watchdog_el = existing_watchdog;
    }
  }

  #applyTheme() {
    const opacity = new String(this.#config.opacity * 0.01).toString();
    document.documentElement?.style.setProperty('--terminal-screen-ocapity', opacity);
    document.documentElement?.style.setProperty('--terminal-screen-font', this.#config.fontfamily);
    document.documentElement?.style.setProperty('--terminal-font-size', this.#config.fontsize);
    document.documentElement?.style.setProperty('--terminal-font-size-ca', this.#config.fontsize_ca);
    document.documentElement?.style.setProperty('--terminal-color-primary', this.#config.color_primary);
    document.documentElement?.style.setProperty('--terminal-color-secondary', this.#config.color_secondary);
    document.documentElement?.style.setProperty('--terminal-color-success', this.#config.color_success);
    document.documentElement?.style.setProperty('--terminal-color-danger', this.#config.color_danger);
    document.documentElement?.style.setProperty('--terminal-color-warning', this.#config.color_warning);
    document.documentElement?.style.setProperty('--terminal-color-info', this.#config.color_info);
    document.documentElement?.style.setProperty('--terminal-color-light', this.#config.color_light);
    document.documentElement?.style.setProperty('--terminal-color-dark', this.#config.color_dark);
    document.documentElement?.style.setProperty('--terminal-color-muted', this.#config.color_muted);
    document.documentElement?.style.setProperty('--terminal-color-white', this.#config.color_white);
  }

  /**
   * (Re)builds the screen widget inside the current `this.el` and points runningCmdCount_el
   * at it. Called from start() on first load, and again after #injectTerminal() replaces
   * `this.el` (because the old node was no longer connected to the document) so buttons that
   * read/write screen state (multiline, reload-shell, ai-mode, ...) keep working instead of
   * touching a detached node. Previously printed output is captured and restored so a
   * re-injection doesn't blank the terminal.
   */
  #bindScreen(): void {
    const elm = this.el.querySelector('#terminal_running_cmd_count');
    if (!elm) {
      throw new ElementNotFoundError('#terminal_running_cmd_count');
    }
    // $FlowFixMe[incompatible-type]
    this.runningCmdCount_el = elm;
    const savedContent = this.screen.getContent();
    this.screen.start(this.el, {
      inputColors: this.#config.colors_domain,
      inputMode: this.#config.multiline ? 'multi' : 'single',
      highlightWords: this.#config.hightlight_words ? this.#config.hightlight_words_list : [],
      maxLines: this.#config.screen_buffer_size,
      onSaveScreen: (content: string) => {
        setStorageSessionItem('terminal_screen', content, err => logger.warn('storage', err));
      },
      onCleanScreen: () => {
        removeStorageSessionItem('terminal_screen');
      },
      onInputKeyUp: ev => {
        this.#onInputKeyUp(ev);
      },
      onInput: () => {
        this.#onInput();
      },
      onAttachFile: () => {
        this.#onClickAttachFile();
      },
      onRemoveAttachment: (index: number) => {
        this.#removeAttachmentAt(index);
      },
      onScreenshotViewport: () => {
        this.#onScreenshotViewport();
      },
      onScreenshotPick: () => {
        this.#onScreenshotPick();
      },
    });
    if (savedContent) {
      this.screen.setContent(savedContent);
    }
    this.#syncInputDisabled();
  }

  async start(): Promise<> {
    if (!this.#wasLoaded) {
      throw new Error(i18n.t('terminal.error.notLoaded', 'Terminal not loaded'));
    }
    this.#commandAssistant = new CommandAssistant(this);
    this.#bindScreen();
    this.onStart();
  }

  /* BASIC FUNCTIONS */
  getShell(): Shell {
    return this.#shell;
  }

  // Install/remove the confirmation gate used for `unsafe` commands while the AI
  // agent drives execution. See #unsafeCmdGuard and the Shell/VMachine wiring.
  setUnsafeCmdGuard(fn: (cmdName: string, cmdRaw: string) => Promise<boolean>) {
    this.#unsafeCmdGuard = fn;
  }

  clearUnsafeCmdGuard() {
    this.#unsafeCmdGuard = null;
  }

  hasUnsafeCmdGuard(): boolean {
    return Boolean(this.#unsafeCmdGuard);
  }

  getConfig(): TerminalOptions {
    return this.#config;
  }

  getCustomSkills(): Array<AICustomSkillDef> {
    return Array.isArray(this.#config.ai_custom_skills) ? this.#config.ai_custom_skills : [];
  }

  getMCPServers(): Array<MCPServerConfig> {
    return Array.isArray(this.#config.mcp_servers) ? this.#config.mcp_servers : [];
  }

  getMCPConfirmedServers(): Set<string> {
    const key = this.#activeConvId ?? '__no_conversation__';
    let confirmed = this.#mcpConfirmedServers.get(key);
    if (confirmed === undefined) {
      confirmed = new Set();
      this.#mcpConfirmedServers.set(key, confirmed);
    }
    return confirmed;
  }

  cleanInputHistory() {
    this.#inputHistory = [];
    removeStorageSessionItem('terminal_screen');
  }

  #saveCurrentScreenSnapshot() {
    const activeConvId = this.#activeConvId;
    if (this.#isAIMode && activeConvId !== null) {
      // Detach this conversation's live printLive element (if any) before serializing —
      // otherwise the snapshot bakes in a frozen copy of it, and the element itself then
      // gets re-parented on top of that copy by the next tick (see getAIRunCtx's printLive
      // wrapper / updateLiveEl), producing two "Thinking..." lines instead of one moving line.
      this.#activeLiveEls.get(activeConvId)?.remove();
      setStorageSessionItem(
        `terminal_ai_screen_${activeConvId}`,
        this.screen.getContent(),
        err => this.screen.printError(err),
      );
    } else if (!this.#isAIMode) {
      const content = this.screen.getContent();
      setStorageSessionItem('terminal_screen', content, err => logger.warn('storage', err));
      setStorageSessionItem('terminal_ai_normal_screen', content, err => this.screen.printError(err));
    }
  }

  async #wakeUp(): Promise<> {
    if (this.#wasLoaded) {
      if (!this.#wasStart) {
        await this.start();
        this.#wasStart = true;
        this.screen.flush();

        // On first start in AI mode, replace buffered normal screen with the active conv screen
        if (this.#isAIMode) {
          const activeId = this.#activeConvId;
          if (activeId !== null) {
            const snap: string = getStorageSessionItem(`terminal_ai_screen_${activeId}`, '');
            if (snap.length > 0) {
              this.screen.setContent(snap);
            } else {
              this.screen.clean();
            }
          } else {
            this.screen.clean();
          }
        }

        // Init commands
        if (!this.#hasExecInitCmds) {
          if (this.#config.init_cmds) {
            await this.execute(this.#config.init_cmds, false, true);
          }
          this.#hasExecInitCmds = true;
        }
      }
    } else {
      throw new Error(i18n.t('terminal.notLoaded', 'Terminal not loaded'));
    }
  }

  #parseAlias(aliases: {[string]: string}, cmd_name: string, args: $ReadOnlyArray<string>): string | void {
    let alias_cmd = aliases[cmd_name];
    if (alias_cmd) {
      const params_len = args.length;
      let index = 0;
      while (index < params_len) {
        const re = new RegExp(`\\$${Number(index) + 1}(?:\\[[^\\]]+\\])?`, 'g');
        alias_cmd = alias_cmd.replaceAll(re, args[index]);
        ++index;
      }
      alias_cmd = alias_cmd.replaceAll(/\$\d+(?:\[([^\]]+)\])?/g, (_, group) => {
        return group || '';
      });
      return alias_cmd;
    }
    return undefined;
  }

  // $FlowFixMe[unclear-type]
  async execute(code: string, store: boolean = true, silent: boolean = false, isolated_frame: boolean = false, update_input: boolean = true, execution_options?: EvalOptions): Promise<any> {
    const track_time = this.#config.show_execution_time;
    const t0 = track_time ? performance.now() : 0;
    if (!silent) {
      this.screen.printCommand(code);
    }
    if (update_input) {
      this.screen.cleanInput();
      this.updateAssistantoptions();
    }
    if (store) {
      this.#storeUserInput(code);
    }

    let cmd_res: mixed;
    try {
      cmd_res = await this.#shell.eval(code, execution_options ?? {
        throwSilentErrors: silent,
        silent: silent,
        aliases: getStorageLocalItem('terminal_aliases', {}),
      }, isolated_frame);
      if (track_time) {
        const ms = Math.round(performance.now() - t0);
        this.screen.print(`<small class='o_terminal-exec-time'>⏱ ${ms} ms</small>`);
      }
    } catch (err) {
      // Silent runs (the AI agent) already surface failures to the LLM via the thrown
      // error below — printing here would show it on screen as if a real user triggered
      // it, when it's an internal/background operation.
      if (!silent) {
        let err_msg = err.data;
        let similar_cmd;
        if (err.constructor === UnknownCommandError) {
          // Search similar commands
          similar_cmd = this.#commandAssistant.searchSimiliarCommand(err.cmd_name);
          if (typeof similar_cmd !== 'undefined') {
            err_msg = i18n.t(
              'terminal.unknownCommand',
              "Unknown command '{{org_cmd}}' at {{start}}:{{end}}. Did you mean '<strong class='o_terminal_click o_terminal_cmd' data-cmd='help {{cmd}}'>{{cmd}}</strong>'?",
              {
                org_cmd: err.cmd_name,
                start: err.start,
                end: err.end,
                cmd: similar_cmd,
              },
            );
          }
        }
        // The suggestion message already says what the plain one does, so don't print both
        if (typeof similar_cmd === 'undefined') {
          this.screen.printError(`${err.name}: ${err.message}`);
        }
        this.screen.printError(err_msg, true);
      }
      if (this.#config.devmode_console_errors) {
        logger.error('core', err);
      }
      throw err;
    }
    return cmd_res;
  }

  // $FlowFixMe[unclear-type]
  async executeAll(code: string, store: boolean = true, silent: boolean = false, isolated_frame: boolean = false, update_input: boolean = true, stop_signal?: AbortSignal): Promise<any> {
    if (!silent) {
      this.screen.printCommand(code);
    }
    if (update_input) {
      this.screen.cleanInput();
      this.updateAssistantoptions();
    }
    if (store) {
      this.#storeUserInput(code);
    }

    let cmd_res: mixed;
    try {
      cmd_res = await this.#shell.evalAll(code, {
        silent: silent,
        aliases: getStorageLocalItem('terminal_aliases', {}),
      }, isolated_frame, stop_signal);
    } catch (err) {
      // Computed unconditionally (not just !silent) so silent runs (the AI agent) can also
      // self-correct: err.data becomes a plain-text hint that describeCommandError() surfaces
      // to the LLM — a specific "did you mean X" when searchSimiliarCommand is confident
      // (length-normalized edit distance, see command_assistant.mjs), else a pointer back at
      // the real catalog rather than a guess.
      let similar_cmd;
      if (err.constructor === UnknownCommandError) {
        similar_cmd = this.#commandAssistant.searchSimiliarCommand(err.cmd_name);
        err.data =
          typeof similar_cmd !== 'undefined'
            ? i18n.t(
                'terminal.unknownCommandSuggestion',
                "Unknown command '{{org_cmd}}'. Did you mean '{{cmd}}'? If not, run 'help --all' to list every command.",
                {org_cmd: err.cmd_name, cmd: similar_cmd},
              )
            : i18n.t(
                'terminal.unknownCommandAgentHint',
                "Unknown command '{{org_cmd}}'. It is not a registered command — check the AVAILABLE COMMANDS list already provided, or run 'help --all' to list every command.",
                {org_cmd: err.cmd_name},
              );
      }
      // Silent runs (the AI agent) already surface failures to the LLM via the thrown
      // error below — printing here would show it on screen as if a real user triggered
      // it, when it's an internal/background operation.
      if (!silent) {
        let err_msg = err.data;
        if (err.constructor === UnknownCommandError && typeof similar_cmd !== 'undefined') {
          err_msg = i18n.t(
            'terminal.unknownCommand',
            "Unknown command '{{org_cmd}}' at {{start}}:{{end}}. Did you mean '<strong class='o_terminal_click o_terminal_cmd' data-cmd='help {{cmd}}'>{{cmd}}</strong>'?",
            {
              org_cmd: err.cmd_name,
              start: err.start,
              end: err.end,
              cmd: similar_cmd,
            },
          );
        }
        if (typeof similar_cmd === 'undefined') {
          this.screen.printError(`${err.name}: ${err.message}`);
        }
        this.screen.printError(err_msg, true);
      }
      if (this.#config.devmode_console_errors) {
        logger.error('core', err);
      }
      throw err;
    }
    return cmd_res;
  }

  async #invokeExternalCommand(meta: JobMetaInfo): Promise<mixed> {
    const aliases = getStorageLocalItem('terminal_aliases', {});
    if (meta.info.cmdName in aliases) {
      const alias_cmd = this.#parseAlias(aliases, meta.info.cmdName, meta.info.args);
      return await this.#shell.eval(alias_cmd || '', meta.info.executionOptions);
    }

    if (typeof meta.info.cmdDef.callback === 'undefined') {
      throw new InvalidCommandDefintionError();
    }

    // $FlowFixMe[class-object-subtyping]
    const call_ctx = {
      meta: meta,
      // $FlowFixMe[class-object-subtyping]
      // $FlowFixMe[incompatible-variance]
      // $FlowFixMe[incompatible-type]
      screen: meta.silent ? new Proxy(this.screen, ScreenCommandSilentHandler) : new Proxy(this.screen, ScreenCommandHandler),
    };
    const cb = meta.info.cmdDef.callback;
    // $FlowFixMe[incompatible-type]
    return await cb.call(this, meta.info.kwargs, call_ctx);
  }

  /* VISIBILIY */
  async doShow() {
    if (!this.#wasLoaded) {
      return;
    }
    // Only start the terminal if needed
    await this.#wakeUp();
    // Re-disable the trap if a new modal opens while the terminal is visible.
    // Bootstrap 5 fires native DOM events; Bootstrap 4 fires only jQuery events.
    document.addEventListener('shown.bs.modal', this.#boundDisableModalFocusTrap);
    try {
      // $FlowFixMe[prop-missing]
      window.$(document).on('shown.bs.modal', this.#boundDisableModalFocusTrap);
    } catch (_err) {
      // jQuery not available
    }
    this.#disableModalFocusTrap();
    this.screen.show();
    this.#updateJobsInfo();
  }

  async doHide() {
    document.removeEventListener('shown.bs.modal', this.#boundDisableModalFocusTrap);
    try {
      // $FlowFixMe[prop-missing]
      window.$(document).off('shown.bs.modal', this.#boundDisableModalFocusTrap);
    } catch (_err) {
      // jQuery not available
    }
    this.#enableModalFocusTrap();
    this.screen.hide();
    this.#updateJobsInfo();
  }

  doToggle(show: boolean | void): Promise<> {
    if (typeof show === 'undefined') {
      if (this.#isTerminalVisible()) {
        return this.doHide();
      }
      return this.doShow();
    } else if (show) {
      return this.doShow();
    }
    return this.doHide();
  }

  createTerminal() {
    this.#injectTerminal();
    this.#initGuard();
  }

  async getContext(extra_context: ?{[string]: mixed}): Promise<{[string]: mixed}> {
    return {...this.userContext, ...extra_context};
  }

  // Opt-in AI Watchdog mode: force true/false to set explicitly, omit to toggle. Returns the new state.
  toggleWatchdogMode(force?: boolean): boolean {
    const next = typeof force === 'boolean' ? force : !this.#isWatchdogMode;
    this.#isWatchdogMode = next;
    setStorageLocalItem('terminal_watchdog_mode', next, err => this.screen.printError(err));
    setWatchdogStimulusEnabled(next);
    this.#watchdog_el?.classList.toggle('terminal-watchdog-active', next);
    if (!next) {
      this.#hideWatchdog();
    }
    return next;
  }

  isWatchdogModeEnabled(): boolean {
    return this.#isWatchdogMode;
  }

  // Precedence: this instance's explicit choice (watchdog -m) > the Options page default
  // (#config.watchdog_model). Deliberately does NOT fall back to aiState.model (the AI sidebar's
  // active model) — the watchdog must stay fully independent of whatever's active for manual
  // chat/agent use, see #resolveWatchdogConnection.
  getWatchdogModel(): string {
    const stored: mixed = getStorageLocalItem('terminal_watchdog_model', null);
    if (typeof stored === 'string' && stored.length > 0) {
      return stored;
    }
    if (typeof this.#config.watchdog_model === 'string' && this.#config.watchdog_model.length > 0) {
      return this.#config.watchdog_model;
    }
    return '';
  }

  // Options → AI Watchdog lets the watchdog run its own dedicated provider (e.g. a local
  // server), independent of whatever's active for manual chat — same reference-by-name
  // convention as ai_models/terminal_ai_active_provider. Deliberately does NOT fall back to the
  // currently active aiState connection when no dedicated provider is configured (or its saved
  // name no longer matches an entry): the watchdog's messages must stay independent of the AI
  // sidebar/agent mode, so "nothing dedicated configured" means "nothing to call" (null), not
  // "borrow the agent connection". See hasWatchdogConnection()/cmdWatchdog.noProvider for the
  // user-facing warning.
  #resolveWatchdogConnection(): {url: string, apiKey: ?string, provider: ?string, maxTokens: ?number} | null {
    const providerName = this.#config.watchdog_provider;
    if (typeof providerName === 'string' && providerName.length > 0) {
      const providers: Array<AIModelConfig> = Array.isArray(this.#config.ai_models) ? this.#config.ai_models : [];
      const found = providers.find(p => p.name === providerName);
      if (found) {
        return {
          url: found.url,
          apiKey: found.api_key || null,
          // 'openai' (streamRequest's own default), NOT null — a null provider here would fall
          // through to aiState.provider in streamRequest(), silently re-coupling the watchdog to
          // whatever's active in the AI sidebar. Only reachable for a hand-edited/imported entry
          // with an empty provider field; the Options form always writes a non-empty one.
          provider: found.provider || 'openai',
          maxTokens: found.max_tokens > 0 ? found.max_tokens : null,
        };
      }
    }
    return null;
  }

  setWatchdogModel(model: string) {
    setStorageLocalItem('terminal_watchdog_model', model, err => this.screen.printError(err));
  }

  // Same precedence as getWatchdogModel(): instance override (watchdog -r) > Options default
  // (#config.watchdog_reasoning) > '' (no override sent — current/legacy behaviour, see consult.mjs).
  getWatchdogReasoning(): string {
    const stored: mixed = getStorageLocalItem('terminal_watchdog_reasoning', null);
    if (typeof stored === 'string' && stored.length > 0) {
      return stored;
    }
    if (typeof this.#config.watchdog_reasoning === 'string' && this.#config.watchdog_reasoning.length > 0) {
      return this.#config.watchdog_reasoning;
    }
    return '';
  }

  setWatchdogReasoning(reasoning: string) {
    setStorageLocalItem('terminal_watchdog_reasoning', reasoning, err => this.screen.printError(err));
  }

  // Same precedence chain as getWatchdogReasoning(): instance override (watchdog -pf) > Options
  // default (#config.watchdog_profile) > 'technical'. Unlike reasoning, there is no "no override"
  // state — every consult needs a persona, so this never returns ''.
  getWatchdogProfile(): string {
    const stored: mixed = getStorageLocalItem('terminal_watchdog_profile', null);
    if (typeof stored === 'string' && stored.length > 0) {
      return stored;
    }
    if (typeof this.#config.watchdog_profile === 'string' && this.#config.watchdog_profile.length > 0) {
      return this.#config.watchdog_profile;
    }
    return 'technical';
  }

  setWatchdogProfile(profile: string) {
    setStorageLocalItem('terminal_watchdog_profile', profile, err => this.screen.printError(err));
  }

  // Whether the watchdog has anything to call right now — requires its OWN dedicated
  // Options-page provider (Options → AI Watchdog); it never borrows the AI sidebar's active
  // connection, see #resolveWatchdogConnection. Used by `watchdog` to warn the user instead
  // of silently enabling a watchdog that will never actually fire.
  hasWatchdogConnection(): boolean {
    return this.#resolveWatchdogConnection() !== null;
  }

  /* PRIVATE METHODS*/
  #getActiveHistory(): Array<string> {
    return this.#isAIMode ? this.#aiInputHistory : this.#inputHistory;
  }

  #storeUserInput(strInput: string) {
    if (this.#inputHistory.at(-1) === strInput) {
      return;
    }
    this.#inputHistory.push(strInput);
    setStorageSessionItem('terminal_history', this.#inputHistory, err => this.screen.printError(err, true));
    this.#searchHistoryIter = this.#inputHistory.length;
  }

  #storeAIInput(strInput: string) {
    const convId = this.#activeConvId;
    if (convId === null) {
      return;
    }
    if (this.#aiInputHistory.at(-1) === strInput) {
      return;
    }
    this.#aiInputHistory.push(strInput);
    setStorageLocalItem(`terminal_ai_history_${convId}`, this.#aiInputHistory, err => this.screen.printError(err));
    this.#searchHistoryIter = this.#aiInputHistory.length;
  }

  #loadAIHistory(convId: string) {
    this.#aiInputHistory = getStorageLocalItem(`terminal_ai_history_${convId}`, []);
    this.#searchHistoryIter = this.#aiInputHistory.length;
    this.#searchHistoryQuery = '';
  }

  #isTerminalVisible(): boolean {
    return this.el.classList.contains('terminal-transition-topdown');
  }

  printWelcomeMessage() {
    this.screen.print(renderWelcome(this.VERSION));
  }

  #doSearchPrevHistory(): string | void {
    const hist = this.#getActiveHistory();
    const orig_iter = this.#searchHistoryIter;
    const last_str = hist[this.#searchHistoryIter];
    this.#searchHistoryIter = hist.findLastIndex((item, i) => {
      if (this.#searchHistoryQuery) {
        return item !== last_str && item.indexOf(this.#searchHistoryQuery) === 0 && i <= this.#searchHistoryIter;
      }
      return i < this.#searchHistoryIter;
    });
    if (this.#searchHistoryIter === -1) {
      this.#searchHistoryIter = orig_iter;
      return undefined;
    }
    return hist[this.#searchHistoryIter];
  }

  #doSearchNextHistory(): string | void {
    const hist = this.#getActiveHistory();
    const last_str = hist[this.#searchHistoryIter];
    this.#searchHistoryIter = hist.findIndex((item, i) => {
      if (this.#searchHistoryQuery) {
        return item !== last_str && item.indexOf(this.#searchHistoryQuery) === 0 && i >= this.#searchHistoryIter;
      }
      return i > this.#searchHistoryIter;
    });
    if (this.#searchHistoryIter === -1) {
      this.#searchHistoryIter = hist.length;
      return undefined;
    }
    return hist[this.#searchHistoryIter];
  }

  _setAIWorking(value: boolean, convId: ?string) {
    this._isAIWorking = value;
    if (value) {
      this.#runningConvId = convId ?? null;
    } else {
      // Retire the finished run's tracked live element. Left tracked, it would be a
      // permanently-frozen historical "Thinking..." line by now — but #saveCurrentScreenSnapshot
      // and #activateConvScreen don't know that, and would keep detaching/reattaching it (moving
      // it to the end of the transcript) on every future, completely unrelated switch away from
      // and back to this conversation.
      if (this.#runningConvId !== null) {
        this.#activeLiveEls.delete(this.#runningConvId);
      }
      this.#runningConvId = null;
    }
    this.#updateJobsInfo();
    this.screen.setInputBusy(value);
    this.#renderAIConvList();
  }

  // Whether `convId` has an agent run in flight right now, live or backgrounded — drives the
  // spinner in the conversation list (see #renderAIConvList/renderAIConvItem), which stays a
  // reliable "still working" signal even for a conversation the transcript timer can't reach.
  // Tied to #runningConvId, not #activeConvId — the run's home conversation doesn't change
  // just because the user navigates elsewhere to look at something else while it works.
  #isConvBusy(convId: string): boolean {
    return convId === this.#runningConvId;
  }

  // Single source of truth for the AI input's disabled state: disabled only when no
  // conversation is selected. Deliberately independent of _isAIWorking — disabling the
  // native input while a run is in flight would also block answering that same run's
  // pending showQuestion() (routed through #onInputKeyUp's question-active branch, which
  // never reaches #onKeyEnter), since a disabled <input> receives no keyboard events at
  // all. New-run submission is instead blocked in #onKeyEnter (see _isAIWorking check
  // there), which only guards the "start a run" path and leaves question-answering alone.
  #syncInputDisabled() {
    this.screen.setInputDisabled(this.#isAIMode && this.#activeConvId === null);
  }

  // Whether `convId` is the conversation actually on screen right now. Requires AI mode
  // too, not just a matching id — leaving AI mode via the toolbar toggle doesn't clear
  // #activeConvId, and the live screen then renders the normal-terminal transcript instead.
  #isConvLive(convId: string): boolean {
    return this.#isAIMode && convId === this.#activeConvId;
  }

  // Returns the Screen that should receive agent output for `convId` right now: the live
  // screen if that conversation is the one on display, otherwise a detached background
  // Screen dedicated to it, lazily created/seeded from its last saved snapshot. Reconciles
  // and drops a stale background entry if `convId` has since become the active conversation
  // again (e.g. the caller wraps every access in a fresh lookup rather than caching it).
  #getConvScreen(convId: string): Screen {
    if (this.#isConvLive(convId)) {
      return this.screen;
    }
    let bg = this.#bgAIScreens.get(convId);
    if (!bg) {
      bg = new Screen({username: '', host: ''});
      bg.start(document.createElement('div'), {
        inputColors: {},
        inputMode: 'single',
        onCleanScreen: dummyCall,
        onSaveScreen: (content: string) => {
          setStorageSessionItem(`terminal_ai_screen_${convId}`, content, dummyCall);
        },
        onInput: dummyCall,
        onInputKeyUp: dummyCall,
      });
      const snap: string = getStorageSessionItem(`terminal_ai_screen_${convId}`, '');
      if (snap.length > 0) {
        bg.setContent(snap);
      }
      this.#bgAIScreens.set(convId, bg);
    }
    return bg;
  }

  // Content to show when (re)activating `convId`: prefer an in-flight background screen's
  // in-memory content over storage (onSaveScreen is debounced, so storage can lag), and
  // drop the background screen once merged since the live screen now owns the conversation.
  #takeConvScreenContent(convId: string): string {
    const bg = this.#bgAIScreens.get(convId);
    if (bg) {
      this.#bgAIScreens.delete(convId);
      // Same reason as #saveCurrentScreenSnapshot: if convId's live printLive element was
      // re-parented into `bg` by the last tick, serializing it here would bake in a frozen
      // copy, and the original would then land on top of it in the live screen on the next
      // tick — detach first so only the (about-to-reattach) original ever renders.
      this.#activeLiveEls.get(convId)?.remove();
      const content = bg.getContent();
      bg.destroy();
      return content;
    }
    return getStorageSessionItem(`terminal_ai_screen_${convId}`, '');
  }

  // Restores `convId`'s transcript onto the live screen and, if it still has an agent run
  // ticking, reattaches that live element immediately — call this instead of driving
  // #takeConvScreenContent + screen.setContent by hand. Skipping the reattach here would leave
  // a ~100ms gap (until the agent's own next tick) where the ticker is simply absent right
  // after switching to a conversation that's still working, which reads as a stale/unrefreshed
  // screen rather than as "still thinking".
  #activateConvScreen(convId: string) {
    const snap = this.#takeConvScreenContent(convId);
    if (snap.length > 0) {
      this.screen.setContent(snap);
    }
    const liveEl = this.#activeLiveEls.get(convId);
    if (liveEl) {
      this.screen.reattachLiveEl(liveEl);
    }
  }

  // ctx.screen for an agent run tied to `convId`: every property access resolves the target
  // screen fresh (see #getConvScreen), so output keeps landing in the right conversation even
  // if the user switches away mid-run, instead of leaking into whatever is on screen. Same
  // unrestricted surface as passing the real Screen (this call site is Terminal-internal, not
  // a TraSH command callback, so it isn't routed through ScreenCommandHandler's allowlist).
  // showQuestion can't be answered on a background screen (nothing renders it), so it
  // auto-declines instead of hanging forever.
  getAIRunCtx(convId: string): {screen: mixed} {
    const terminal = this;
    const proxy = new Proxy(
      {},
      {
        get(_target: {...}, prop: mixed): mixed {
          if (typeof prop !== 'string') {
            return undefined;
          }
          if (prop === 'showQuestion') {
            return async (question: string, values: $ReadOnlyArray<string>, def_value: string): Promise<mixed> => {
              if (!terminal.#isConvLive(convId)) {
                terminal.#getConvScreen(convId).print(
                  i18n.t(
                    'terminal.ai.questionAutoDeclined',
                    '[Agent] Question auto-declined (conversation not active): {{question}}',
                    {question},
                  ),
                  false,
                  'line-warning',
                );
                return def_value;
              }
              return terminal.#getConvScreen(convId).showQuestion(question, values, def_value);
            };
          }
          if (prop === 'printLive') {
            // A live indicator (the agent's "Thinking... (Xs)" ticker) is created once and
            // then updated in place many times, including by a setInterval that mutates a
            // DOM reference it cached from the initial call — it never asks ctx.screen again.
            // Keep that same element alive across a conversation switch (re-parenting it
            // between the live screen and convId's background screen via updateLiveEl)
            // instead of resolving a fresh target and losing/orphaning it, so the ticker
            // keeps counting instead of freezing when the user switches away and back.
            return (cls?: string): {update: (html: string) => void, el: HTMLElement} => {
              const {el} = terminal.#getConvScreen(convId).printLive(cls);
              terminal.#activeLiveEls.set(convId, el);
              return {
                el,
                update: (html: string) => {
                  terminal.#getConvScreen(convId).updateLiveEl(el, html);
                },
              };
            };
          }
          const screen = terminal.#getConvScreen(convId);
          // $FlowFixMe[prop-missing]
          const ref = screen[prop];
          return typeof ref === 'function' ? ref.bind(screen) : ref;
        },
      },
    );
    return {screen: proxy};
  }

  #updateJobsInfo() {
    if (!this.#wasStart) {
      return;
    }
    const active_jobs = this.#shell.getActiveJobs();
    const count = active_jobs.length;
    if (count) {
      const count_unhealthy = active_jobs.filter(item => !item.healthy).length;
      let str_info = i18n.t('terminal.info.job.running', 'Running {{count}} command(s)', {count});
      if (count_unhealthy) {
        str_info += i18n.t('terminal.info.job.unhealthy', ' ({{count_unhealthy}} unhealthy)', {count: count_unhealthy});
      }
      str_info += '...';
      this.runningCmdCount_el.textContent = str_info;
      this.runningCmdCount_el.classList.remove('hidden');
      const tooltip = this.busyTooltip_el;
      if (tooltip) {
        const text_el = tooltip.querySelector('.o_terminal-busy-tooltip-text');
        if (text_el instanceof HTMLElement) {
          const tooltip_text =
            count === 1
              ? `${active_jobs[0].cmdInfo.cmdName}...`
              : str_info;
          text_el.textContent = tooltip_text;
        }
        if (!this.#isTerminalVisible()) {
          tooltip.classList.add('active');
        } else {
          tooltip.classList.remove('active');
        }
      }
    } else if (this._isAIWorking) {
      const str_info = i18n.t('terminal.info.ai.waiting', 'AI thinking...');
      this.runningCmdCount_el.textContent = str_info;
      this.runningCmdCount_el.classList.remove('hidden');
      const tooltip = this.busyTooltip_el;
      if (tooltip) {
        const text_el = tooltip.querySelector('.o_terminal-busy-tooltip-text');
        if (text_el instanceof HTMLElement) {
          text_el.textContent = str_info;
        }
        if (!this.#isTerminalVisible()) {
          tooltip.classList.add('active');
        } else {
          tooltip.classList.remove('active');
        }
      }
    } else {
      this.runningCmdCount_el.classList.add('hidden');
      this.runningCmdCount_el.textContent = '';
      const tooltip = this.busyTooltip_el;
      if (tooltip) {
        tooltip.classList.remove('active');
      }
    }
  }

  #applySettings(config: TerminalOptions) {
    this.#config = {
      ...this.#config,
      ...config,
    }
    this.#config.term_context = this.#config.term_context || {};
    this.#shell.configureExecution(this.#config);
    this.userContext = {...this.#config.term_context, ...this.userContext};
  }

  updateAssistantoptions(): Promise<mixed> {
    if (this.#isAIMode) {
      this.#assistantOptions = [];
      this.#assistantOptionsTotalCount = 0;
      this.screen.updateAssistantPanelOptions([], -1, 0);
      return Promise.resolve();
    }
    this.#mutexAvailableOptions.cancel();
    this.#mutexAvailableOptions.release();
    return this.#mutexAvailableOptions
      .runExclusive(async () => {
        const user_input = this.screen.getUserInput();
        this.#assistantEditingArg = undefined;
        if (typeof user_input === 'undefined' || user_input.length === 0) {
          // $FlowFixMe[missing-empty-array-annot]
          return [];
        }
        this.#assistantEditingArg = this.#commandAssistant.getEditingArgument(
          user_input,
          this.screen.getInputCaretStartPos(),
        );
        return await this.#commandAssistant.getAvailableOptions(
          user_input,
          this.screen.getInputCaretStartPos(),
          this.#config.cmd_assistant_match_mode,
          this.#config.cmd_assistant_dyn_options_disabled,
        );
      })
      .then(options => {
        this.#selAssistanOption = -1;
        this.#assistantOptions = options.slice(0, this.#config.cmd_assistant_max_results);
        this.#assistantOptionsTotalCount = options.length;
        this.screen.updateAssistantPanelOptions(
          this.#assistantOptions,
          this.#selAssistanOption,
          this.#assistantOptionsTotalCount,
          this.#assistantEditingArg,
        );
      });
  }

  // Leading+trailing debounce: the first input event of a burst updates right away
  // (typing feels instant), further events within the window are collapsed into a
  // single trailing recompute once the burst settles (so holding e.g. backspace
  // doesn't reparse/rerender the assistant panel on every repeated keystroke).
  #scheduleAssistantOptionsUpdate() {
    if (this.#assistantOptionsDebounceTimer !== null) {
      this.#assistantOptionsTrailingPending = true;
      clearTimeout(this.#assistantOptionsDebounceTimer);
    } else {
      this.updateAssistantoptions();
    }
    this.#assistantOptionsDebounceTimer = setTimeout(() => {
      this.#assistantOptionsDebounceTimer = null;
      if (this.#assistantOptionsTrailingPending) {
        this.#assistantOptionsTrailingPending = false;
        this.updateAssistantoptions();
      }
    }, ASSISTANT_OPTIONS_DEBOUNCE_MS);
  }

  // Ensures assistant options reflect the latest input before something
  // (e.g. Tab completion) consumes them, in case a trailing recompute is still pending.
  #flushAssistantOptionsUpdate(): Promise<mixed> {
    if (this.#assistantOptionsDebounceTimer !== null) {
      clearTimeout(this.#assistantOptionsDebounceTimer);
      this.#assistantOptionsDebounceTimer = null;
    }
    if (!this.#assistantOptionsTrailingPending) {
      return Promise.resolve();
    }
    this.#assistantOptionsTrailingPending = false;
    return this.updateAssistantoptions().catch(() => {
      // Do nothing
    });
  }

  /* HANDLE EVENTS */
  onStart() {
    // Override me
  }

  addMessageListener(type: string, callback: MessageListenerCallback) {
    if (!Object.hasOwn(this.#messageListeners, type)) {
      this.#messageListeners = {
        ...this.#messageListeners,
        [type]: [],
      };
    }
    if (this.#messageListeners[type].filter(item => item.name === callback.name).length === 0) {
      this.#messageListeners[type].push(callback);
    }
  }
  removeMessageListener(type: string, callback: MessageListenerCallback) {
    if (typeof callback === 'undefined') {
      delete this.#messageListeners[type];
    } else {
      this.#messageListeners[type] = this.#messageListeners[type].filter(item => item.name !== callback.name);
    }
  }
  #onWindowMessage(ev: MessageEvent) {
    // We only accept messages from ourselves
    if (ev.source !== window) {
      return;
    }
    // $FlowFixMe[incompatible-type]
    const ev_data: {[string]: mixed} = {...ev.data};
    // $FlowFixMe[incompatible-type]
    if (Object.hasOwn(this.#messageListeners, ev_data.type)) {
      // $FlowFixMe[incompatible-type]
      this.#messageListeners[ev_data.type].forEach((callback: MessageListenerCallback) => callback.bind(this)(ev_data));
    }
  }

  #onTerminalToggle() {
    this.doToggle();
  }

  #disableModalFocusTrap() {
    // Bootstrap 4: remove jQuery focus trap and patch the instance so Odoo
    // can't re-attach it by calling _enforceFocus() again after shown.bs.modal
    try {
      // $FlowFixMe[prop-missing]
      window.$(document).off('focusin.bs.modal');
      document.querySelectorAll('.modal.show').forEach(el => {
        // $FlowFixMe[prop-missing]
        const instance = window.$(el).data('bs.modal');
        if (instance && typeof instance._enforceFocus === 'function' && !instance.__origEnforceFocus) {
          instance.__origEnforceFocus = instance._enforceFocus;
          instance._enforceFocus = () => undefined;
        }
      });
    } catch (_err) {
      // jQuery or Bootstrap 4 not available
    }
    // Bootstrap 5: internal FocusTrap instance
    document.querySelectorAll('.modal.show').forEach(el => {
      try {
        // $FlowFixMe[prop-missing]
        const instance = window.bootstrap?.Modal?.getInstance(el);
        // $FlowFixMe[prop-missing]
        instance?._focustrap?.deactivate();
      } catch (_err) {
        // Instance or method not available
      }
    });
  }

  #enableModalFocusTrap() {
    document.querySelectorAll('.modal.show').forEach(el => {
      try {
        // Bootstrap 5
        // $FlowFixMe[prop-missing]
        const bs5 = window.bootstrap?.Modal?.getInstance(el);
        if (bs5) {
          // $FlowFixMe[prop-missing]
          bs5._focustrap?.activate();
          return;
        }
        // Bootstrap 4: restore patched _enforceFocus and re-apply trap
        // $FlowFixMe[prop-missing]
        const bs4 = window.$(el).data('bs.modal');
        if (bs4?.__origEnforceFocus) {
          bs4._enforceFocus = bs4.__origEnforceFocus;
          delete bs4.__origEnforceFocus;
          bs4._enforceFocus();
        }
      } catch (_err) {
        // Instance or method not available
      }
    });
  }

  #onClickTerminalCommand(target: HTMLElement) {
    if (Object.hasOwn(target.dataset, 'cmd')) {
      this.execute(target.dataset.cmd).catch(() => {
        // Do nothing
      });
    }
  }

  #onClickAgentCopy(target: HTMLElement) {
    if (Object.hasOwn(target.dataset, 'cmd')) {
      navigator.clipboard?.writeText(target.dataset.cmd)?.catch(() => {
        // Do nothing
      });
    }
  }

  #onClickToggleMaximize(ev: MouseEvent) {
    this.#config.maximized = !this.#config.maximized;
    if (ev.currentTarget instanceof HTMLElement) {
      const target = ev.currentTarget;
      if (this.#config.maximized) {
        this.el.classList.add('term-maximized');
        target.classList.remove('btn-dark');
        target.classList.add('btn-light');
      } else {
        this.el.classList.remove('term-maximized');
        target.classList.remove('btn-light')
        target.classList.add('btn-dark');
      }
    }
    setStorageSessionItem('screen_maximized', this.#config.maximized, err => this.screen.print(err));
    this.screen.scrollDown();
    this.screen.preventLostInputFocus();
  }

  #onClickToggleScreenPin(ev: MouseEvent) {
    this.#config.pinned = !this.#config.pinned;
    if (ev.currentTarget instanceof HTMLElement) {
      const target = ev.currentTarget;
      if (this.#config.pinned) {
        target.classList.remove('btn-dark');
        target.classList.add('btn-light');
      } else {
        target.classList.remove('btn-light')
        target.classList.add('btn-dark');
      }
    }
    setStorageSessionItem('terminal_pinned', this.#config.pinned, err => this.screen.print(err));
    this.screen.preventLostInputFocus();
  }

  #onClickToggleMultiline(ev: MouseEvent) {
    const question_active = this.screen.getQuestionActive();
    if (typeof question_active !== 'undefined') {
      return;
    }
    this.#config.multiline = !this.#config.multiline;
    if (ev.currentTarget instanceof HTMLElement) {
      const target = ev.currentTarget;
      if (this.#config.multiline) {
        target.classList.remove('btn-dark');
        target.classList.add('btn-light');
        this.screen.setInputMode('multi');
      } else {
        target.classList.remove('btn-light')
        target.classList.add('btn-dark');
        this.screen.setInputMode('single');
      }
    }
    setStorageSessionItem('terminal_multiline', this.#config.multiline, err => this.screen.print(err));
    this.screen.preventLostInputFocus();
  }

  async reloadShell(): Promise<void> {
    this.#shell.resetVM();
  }

  async #onClickReloadShell() {
    this.screen.refresh();
    this.cleanInputHistory();
    await this.reloadShell();
    this.#updateJobsInfo();
    this.updateAssistantoptions();
    if (!this.#isAIMode) {
      this.printWelcomeMessage();
    }
  }

  #onClickToggleDebug() {
    const params = new URLSearchParams(window.location.search);
    const cur = params.get('debug');
    let curMode = 0;
    if (cur === '1') {
      curMode = 1;
    } else if (cur === 'assets') {
      curMode = 2;
    }
    const nextMode = (curMode + 1) % 3;
    params.set('debug', nextMode === 1 ? '1' : nextMode === 2 ? 'assets' : '');
    window.location.search = params.toString();
  }

  #onKeyEnter() {
    if (this.#isAIMode) {
      const input = this.screen.getUserInput();
      const hasPendingAttachments = this.#pendingAttachments.length > 0;
      if (!input.trim() && !hasPendingAttachments) {
        return;
      }
      // Only one #unsafeCmdGuard/aiRuntime.controller slot exists terminal-wide, so a second
      // run started here (e.g. after switching to another conversation to type while the
      // first is still working) would silently steal them from the first. Switching
      // conversations to read them mid-run stays allowed; only starting a new run is blocked.
      if (this._isAIWorking) {
        this.screen.print(
          i18n.t(
            'terminal.ai.busyBlocked',
            "[!] Can't send: an AI request is already running (see the conversation list). Wait for it to finish or switch to it.",
          ),
          false,
          'line-warning',
        );
        return;
      }
      if (input.trim()) {
        this.screen.printCommand(input);
      }
      if (this.#pendingAttachments.length > 0) {
        this.screen.printAttachments(this.#pendingAttachments);
      }
      if (this.#activeConvId === null) {
        const convName = input.slice(0, 40) || i18n.t('terminal.ai.newConversation', 'New conversation');
        this.createAIConversation(convName);
      }
      if (input.trim()) {
        this.#storeAIInput(input);
      }
      this.#searchHistoryQuery = '';
      this.screen.cleanInput();
      this.updateAssistantoptions();
      const attachments = this.#pendingAttachments.slice();
      this.#clearPendingAttachments();
      this.onAIModeInput(input, attachments).catch(() => {
        // Do nothing
      });
      this.screen.preventLostInputFocus();
      return;
    }
    this.execute(this.screen.getUserInput()).catch(() => {
      // Do nothing
    });
    this.#searchHistoryQuery = '';
    this.#searchHistoryIter = this.#inputHistory.length;
    this.screen.preventLostInputFocus();
  }
  #onKeyArrowUp() {
    if (typeof this.#searchHistoryQuery === 'undefined') {
      this.#searchHistoryQuery = this.screen.getUserInput();
    }
    const found_hist = this.#doSearchPrevHistory();
    if (typeof found_hist !== 'undefined' && found_hist !== '') {
      this.screen.updateInput(found_hist);
    }
  }
  #onKeyArrowDown() {
    if (typeof this.#searchHistoryQuery === 'undefined') {
      this.#searchHistoryQuery = this.screen.getUserInput();
    }
    const found_hist = this.#doSearchNextHistory();
    if (typeof found_hist !== 'undefined' && found_hist !== '') {
      this.screen.updateInput(found_hist);
    } else {
      this.#searchHistoryQuery = '';
      this.screen.cleanInput();
    }
  }
  #onKeyArrowRight(ev: KeyboardEvent) {
    const user_input = this.screen.getUserInput();
    if (user_input && ev.target instanceof HTMLInputElement && ev.target.selectionStart === user_input.length) {
      const histLen = this.#getActiveHistory().length;
      this.#searchHistoryQuery = user_input;
      this.#searchHistoryIter = histLen;
      this.#onKeyArrowUp();
      this.#searchHistoryQuery = user_input;
      this.#searchHistoryIter = histLen;
    }
    this.updateAssistantoptions();
  }
  #onKeyArrowLeft() {
    this.updateAssistantoptions();
  }
  async #onKeyTab(ev: KeyboardEvent) {
    const user_input = this.screen.getUserInput();
    if (isEmpty(user_input)) {
      return;
    }
    await this.#flushAssistantOptionsUpdate();
    const parse_info = this.#shell.parse(user_input);
    const [sel_cmd_index, sel_token_index, _unused, sel_level] = this.#commandAssistant.getSelectedParameterIndex(
      parse_info,
      this.screen.getInputCaretStartPos(),
    );
    if (typeof sel_cmd_index === 'undefined') {
      return;
    }
    const cur_token = parse_info.inputTokens[sel_level][sel_token_index];
    if (ev.shiftKey) {
      --this.#selAssistanOption;
    } else {
      ++this.#selAssistanOption;
    }
    if (this.#selAssistanOption >= this.#assistantOptions.length) {
      this.#selAssistanOption = 0;
    } else if (this.#selAssistanOption < 0) {
      this.#selAssistanOption = this.#assistantOptions.length - 1;
    }
    const option = this.#assistantOptions[this.#selAssistanOption];
    if (typeof option === 'undefined') {
      return;
    }
    if (typeof option.string !== 'undefined') {
      this.screen.replaceUserInputToken(parse_info.inputRawString, cur_token, option.string);
    }
    this.screen.updateAssistantPanelOptions(
      this.#assistantOptions,
      this.#selAssistanOption,
      this.#assistantOptionsTotalCount,
      this.#assistantEditingArg,
    );
  }

  #onInput() {
    const question_active = this.screen.getQuestionActive();
    if (typeof question_active === 'undefined') {
      // Fish-like feature
      this.#scheduleAssistantOptionsUpdate();
      const user_input = this.screen.getUserInput();
      this.#searchHistoryQuery = user_input;
      this.#searchHistoryIter = this.#inputHistory.length;
      if (user_input) {
        const found_hist = this.#doSearchPrevHistory();
        this.screen.updateShadowInput(found_hist || '');
        this.#searchHistoryIter = this.#inputHistory.length;
      } else {
        this.screen.cleanShadowInput();
      }
    }
  }

  #onInputKeyUp(ev: KeyboardEvent) {
    const question_active = this.screen.getQuestionActive();
    if (typeof question_active === 'undefined') {
      if (this.#config.multiline) {
        if (ev.ctrlKey && ev.keyCode === keyCode.ENTER) {
          this.#onKeyEnter();
        }
      } else {
        if (ev.keyCode === keyCode.ENTER) {
          this.#onKeyEnter();
        } else if (ev.keyCode === keyCode.UP) {
          this.#onKeyArrowUp();
        } else if (ev.keyCode === keyCode.DOWN) {
          this.#onKeyArrowDown();
        } else if (ev.keyCode === keyCode.RIGHT) {
          this.#onKeyArrowRight(ev);
        } else if (ev.keyCode === keyCode.LEFT) {
          this.#onKeyArrowLeft();
        } else if (ev.keyCode === keyCode.TAB) {
          this.#onKeyTab(ev);
        } else {
          this.#searchHistoryIter = this.#inputHistory.length;
          this.#searchHistoryQuery = '';
        }
      }
    } else {
      if (ev.keyCode === keyCode.ENTER) {
        this.screen.responseQuestion(question_active, ev.target instanceof HTMLInputElement ? ev.target.value : '');
      } else if (ev.keyCode === keyCode.ESCAPE) {
        this.screen.rejectQuestion(question_active, i18n.t('terminal.question.aborted', 'Operation aborted'));
        ev.preventDefault();
      }
    }
  }

  /* AI PROVIDER + MODEL SELECTORS */
  #populateAIProviderSelector() {
    const selectEl = this.#aiProviderSelect_el;
    if (!selectEl) {
      return;
    }
    const providers = Array.isArray(this.#config.ai_models) ? this.#config.ai_models : [];
    while (selectEl.options.length > 1) {
      selectEl.remove(1);
    }
    for (const p of providers) {
      const opt = document.createElement('option');
      opt.value = p.name;
      opt.textContent = p.name;
      selectEl.appendChild(opt);
    }
    const activeProviderName: string | null = getStorageLocalItem('terminal_ai_active_provider', null);
    if (activeProviderName !== null) {
      selectEl.value = activeProviderName;
    }
    // No network here: this runs on every page load, and most loads never open AI mode.
    this.#applyAIProvider(selectEl.value, false);
  }

  #applyAIProvider(name: string, fetchModels: boolean = true) {
    const providers = Array.isArray(this.#config.ai_models) ? this.#config.ai_models : [];
    const found = providers.find(p => p.name === name);
    if (found) {
      aiState.url = found.url;
      aiState.apiKey = found.api_key || null;
      aiState.provider = found.provider || null;
      aiState.timeout = found.timeout > 0 ? found.timeout : null;
      aiState.maxTokens = found.max_tokens > 0 ? found.max_tokens : null;
    } else {
      aiState.url = null;
      aiState.apiKey = null;
      aiState.provider = null;
      aiState.timeout = null;
      aiState.maxTokens = null;
    }
    this.#resetAIModelSelector(found);
    if (fetchModels && found) {
      this.#loadAIModels(found);
    }
  }

  #onChangeAIProvider(ev: Event) {
    if (!(ev.target instanceof HTMLSelectElement)) {
      return;
    }
    const name = ev.target.value;
    setStorageLocalItem('terminal_ai_active_provider', name || null, err => this.screen.printError(err));
    this.#applyAIProvider(name);
    if (this.#activeConvId !== null) {
      this.saveConvAISetting(this.#activeConvId, 'provider', name);
    }
  }

  // Clears the model select and preselects the remembered model (if any) for the
  // given provider without hitting the network — the live list is only fetched
  // lazily, see #ensureAIModelsLoaded / #loadAIModels.
  #resetAIModelSelector(provider: AIModelConfig | void) {
    const selectEl = this.#aiModelSelect_el;
    if (!selectEl) {
      return;
    }
    while (selectEl.options.length > 1) {
      selectEl.remove(1);
    }
    this.#aiModelsLoadedProvider = null;
    if (!provider) {
      selectEl.disabled = true;
      this.#applyAIModel('');
      return;
    }
    selectEl.disabled = false;
    const convModel = this.#activeConvId !== null ? this.getConvAISettings(this.#activeConvId).model : '';
    const remembered = getStorageLocalItem<{[string]: string}>('terminal_ai_active_models', {});
    const rememberedModel = convModel || remembered[provider.name];
    if (rememberedModel) {
      const opt = document.createElement('option');
      opt.value = rememberedModel;
      opt.textContent = rememberedModel;
      selectEl.appendChild(opt);
      selectEl.value = rememberedModel;
    }
    this.#applyAIModel(selectEl.value);
  }

  #checkTrustedSite() {
    this.#isTrustedSite = false;
    postMessage('ODOO_TERM_TRUST_CHECK', {});
  }

  async #onTrustResult(data: MessageListenerData): Promise<mixed> {
    this.#isTrustedSite = data.trusted === true;
    const warning = this.el.querySelector('.terminal-ai-untrusted');
    if (warning) {
      const text = warning.querySelector('.terminal-ai-untrusted-text');
      if (text) {
        text.textContent = i18n.t(
          'terminal.ai.untrusted.warning',
          'This site is not trusted: the AI will not work here. Add {{origin}} to "Trusted Sites" in the extension options.',
          {origin: window.location.origin, interpolation: {escapeValue: false}},
        );
      }
      warning.toggleAttribute('hidden', this.#isTrustedSite);
    }
    if (this.#isTrustedSite && this.#isAIMode) {
      this.#ensureAIModelsLoaded();
    }
  }

  // Fetches the live model list for the given provider the first time it's needed
  // (provider switch, or entering AI mode) instead of on every page load.
  #ensureAIModelsLoaded() {
    const providerName = this.#aiProviderSelect_el?.value;
    if (providerName === undefined || providerName === '' || this.#aiModelsLoadedProvider === providerName) {
      return;
    }
    const providers = Array.isArray(this.#config.ai_models) ? this.#config.ai_models : [];
    const found = providers.find(p => p.name === providerName);
    if (found) {
      this.#loadAIModels(found);
    }
  }

  async #loadAIModels(provider: AIModelConfig) {
    const selectEl = this.#aiModelSelect_el;
    if (!selectEl) {
      return;
    }
    // Session-cached per provider (name+url) so a persisted AI mode doesn't refetch
    // on every page navigation — a fresh Terminal instance is created on each one.
    const cache = getStorageSessionItem<{[string]: {url: string, models: Array<string>}}>(
      'terminal_ai_models_cache',
      {},
    );
    const cached = cache[provider.name];
    let models: Array<string>;
    if (cached && cached.url === provider.url) {
      models = cached.models;
    } else {
      this.#aiModelFetchController?.abort();
      const controller = new AbortController();
      this.#aiModelFetchController = controller;
      try {
        models = await listModels(provider.url, provider.api_key || null, provider.provider, controller.signal);
      } catch (err) {
        if (controller.signal.aborted) {
          return;
        }
        this.screen.printError(
          i18n.t(
            'terminal.ai.modelsLoadError',
            'Could not load the models list ({{error}}). Grant access to this URL in the extension options (AI Providers section) and try again.',
            {error: err instanceof Error ? err.message : String(err)},
          ),
        );
        return;
      }
      if (controller.signal.aborted || this.#aiProviderSelect_el?.value !== provider.name) {
        return;
      }
      cache[provider.name] = {url: provider.url, models};
      setStorageSessionItem('terminal_ai_models_cache', cache, err => this.screen.printError(err));
    }
    const convModel = this.#activeConvId !== null ? this.getConvAISettings(this.#activeConvId).model : '';
    const remembered = getStorageLocalItem<{[string]: string}>('terminal_ai_active_models', {});
    const toSelect = convModel || remembered[provider.name] || selectEl.value;
    while (selectEl.options.length > 1) {
      selectEl.remove(1);
    }
    for (const m of models) {
      const opt = document.createElement('option');
      opt.value = m;
      opt.textContent = m;
      selectEl.appendChild(opt);
    }
    if (toSelect && models.indexOf(toSelect) !== -1) {
      selectEl.value = toSelect;
    }
    this.#aiModelsLoadedProvider = provider.name;
    this.#applyAIModel(selectEl.value);
  }

  #applyAIModel(name: string) {
    aiState.model = name || null;
  }

  #onChangeAIModel(ev: Event) {
    if (!(ev.target instanceof HTMLSelectElement)) {
      return;
    }
    const name = ev.target.value;
    const providerName = this.#aiProviderSelect_el?.value;
    if (providerName !== undefined && providerName !== '') {
      const remembered = getStorageLocalItem<{[string]: string}>('terminal_ai_active_models', {});
      remembered[providerName] = name;
      setStorageLocalItem('terminal_ai_active_models', remembered, err => this.screen.printError(err));
    }
    this.#applyAIModel(name);
    if (this.#activeConvId !== null) {
      this.saveConvAISetting(this.#activeConvId, 'model', name);
    }
  }

  // openai-provider only (see providers/openai.mjs reasoningEffort) — harmless to leave set while
  // on another provider, since streamRequest() only forwards it to the openai branch.
  #setAIReasoning(value: string) {
    aiState.reasoning = value || null;
    const label = this.#aiReasoningBtn_el?.querySelector('.terminal-ai-reasoning-btn-label');
    if (label) {
      label.textContent = value;
    }
    this.#aiReasoningBtn_el?.classList.toggle('terminal-ai-reasoning-btn-active', value.length > 0);
    for (const item of this.#aiReasoningMenu_el?.querySelectorAll('.terminal-ai-reasoning-menu-item') ?? []) {
      if (item instanceof HTMLElement) {
        const itemValue = String(item.dataset['value'] ?? '');
        item.classList.toggle('terminal-ai-reasoning-menu-item-active', itemValue === value);
      }
    }
  }

  #onClickToggleReasoningMenu(ev: MouseEvent) {
    ev.stopPropagation();
    this.#aiReasoningMenu_el?.classList.toggle('terminal-ai-reasoning-menu-active');
  }

  #onClickReasoningMenuItem(ev: MouseEvent) {
    const item = ev.target instanceof HTMLElement ? ev.target.closest('.terminal-ai-reasoning-menu-item') : null;
    if (!(item instanceof HTMLElement)) {
      return;
    }
    const value = item.dataset['value'] ?? '';
    setStorageLocalItem('terminal_ai_reasoning', value || null, err => this.screen.printError(err));
    this.#setAIReasoning(value);
    if (this.#activeConvId !== null) {
      this.saveConvAISetting(this.#activeConvId, 'reasoning', value);
    }
    this.#aiReasoningMenu_el?.classList.remove('terminal-ai-reasoning-menu-active');
  }

  /* AI CONVERSATIONS */
  #getConversations(): Array<AIConversation> {
    return getStorageLocalItem('terminal_ai_conversations', []);
  }

  #saveConversations(convs: Array<AIConversation>) {
    setStorageLocalItem('terminal_ai_conversations', convs, err => this.screen.printError(err));
  }

  #renderAIConvList() {
    const listEl = this.#aiConvList_el;
    if (!listEl) {
      return;
    }
    const convs = this.#getConversations();
    if (convs.length === 0) {
      const hint = parseHTML(
        "<div class='terminal-ai-conv-empty-hint'>" +
          "<span class='terminal-ai-conv-empty-arrow'>&#8593;</span>" +
          `<span>${i18n.t('terminal.ai.noConversationsHint', 'Create a new conversation to start')}</span>` +
          `<button class='terminal-ai-conv-empty-options'>${i18n.t('terminal.ai.noModelsHint', 'Configure AI providers in the extension options')}</button>` +
          '</div>',
      );
      hint.querySelector('.terminal-ai-conv-empty-options')?.addEventListener('click', () => {
        postMessage('ODOO_TERM_OPEN_OPTIONS', {});
      });
      listEl.replaceChildren(hint);
    } else {
      listEl.replaceChildren(
        ...convs.map(c => parseHTML(renderAIConvItem(c.id, c.name, c.id === this.#activeConvId, this.#isConvBusy(c.id)))),
      );
    }
  }

  #onClickToggleAIMode(ev: MouseEvent) {
    this.#saveCurrentScreenSnapshot();
    this.#isAIMode = !this.#isAIMode;
    this.screen.clean();
    if (ev.currentTarget instanceof HTMLElement) {
      const target = ev.currentTarget;
      if (this.#isAIMode) {
        this.el.classList.add('terminal-ai-mode');
        target.classList.remove('btn-dark');
        target.classList.add('btn-light');
        this.#renderAIConvList();
        this.updateAssistantoptions();
        const activeId = this.#activeConvId;
        if (activeId !== null) {
          this.#loadAIHistory(activeId);
          this.#activateConvScreen(activeId);
        } else {
          this.#aiInputHistory = [];
          this.#searchHistoryIter = 0;
          this.#searchHistoryQuery = '';
        }
        this.#syncInputDisabled();
        this.#syncSyspromptPanel();
        this.#syncAIRunSettingsForConv(activeId);
        this.#checkTrustedSite();
      } else {
        this.el.classList.remove('terminal-ai-mode');
        target.classList.remove('btn-light');
        target.classList.add('btn-dark');
        this.updateAssistantoptions();
        this.#searchHistoryIter = this.#inputHistory.length;
        this.#searchHistoryQuery = '';
        const snap: string = getStorageSessionItem('terminal_ai_normal_screen', '');
        if (snap.length > 0) {
          this.screen.setContent(snap);
        }
        this.#syncInputDisabled();
      }
    }
    setStorageSessionItem('terminal_ai_mode', this.#isAIMode, err => this.screen.printError(err));
    this.#updateAIIdleEffect();
    this.screen.preventLostInputFocus();
  }

  // Reactive: every stimulus fires an automatic one-shot consult (see @ai/watchdog/consult —
  // plain chat, no tools, no run_command, so it can never touch the page while the user is
  // working). The consult itself decides whether there's anything concrete/useful to say (it
  // returns '' otherwise, see NOTHING_TOKEN) — so the watchdog stays fully invisible for the
  // common case where nothing is wrong, instead of peeking out on every save/open just to say so.
  // #watchdogBusy is a correctness guard against overlapping requests racing each other, not a
  // cost throttle — token cost is the user's call.
  async #onWatchdogStimulus(stim: WatchdogStimulus) {
    if (stim.type === 'error') {
      // Logged unconditionally, before #watchdogBusy/profile can drop it — same "classify every
      // outcome instead of guessing" pattern @ai/watchdog/consult already uses for truncation/
      // reasoning. This is what tells the NEXT "the exception explanation is generic" report
      // apart: label still reading OWL's own wrapper text ("...see this Error's cause property")
      // means the cause-chain walk (stimuli.mjs causeChain()) didn't reach the real error — a
      // stimuli.mjs bug; label reading the actual exception but the bubble still being vague
      // means the input was fine and the system prompt is the problem instead. Don't guess which
      // one it is from the bubble text alone, check this line first.
      logger.info(
        'watchdog',
        `error stimulus: "${stim.label}"${typeof stim.detail === 'string' && stim.detail.length > 0 ? ` (detail: ${stim.detail.length} chars)` : ' (no detail/stack)'}`,
      );
    }
    if (this.#watchdogBusy) {
      return;
    }
    // Exceptions (RPC errors + uncaught JS errors, see @ai/watchdog/stimuli) are deliberately a
    // technical-profile-only concern — explaining a stack trace/traceback is exactly the kind of
    // thing an accounting/sales persona has no use for. Gated here (not in stimuli.mjs, which
    // stays profile-agnostic by design) so switching profile takes effect immediately without
    // reinstalling any listener, and so non-technical profiles skip the AI call entirely instead
    // of just staying silent about it.
    if (stim.type === 'error' && this.getWatchdogProfile() !== 'technical') {
      return;
    }
    const connection = this.#resolveWatchdogConnection();
    if (connection === null) {
      return;
    }
    this.#watchdogBusy = true;
    try {
      const reasoning = this.getWatchdogReasoning();
      const text = await runWatchdogConsult(
        stim,
        connection,
        this.getWatchdogModel(),
        60,
        reasoning.length > 0 ? reasoning : null,
        this.getWatchdogProfile(),
      );
      if (text.length === 0) {
        return;
      }
      this.#watchdogHistory.unshift({stim, text});
      if (this.#watchdogHistory.length > WATCHDOG_HISTORY_MAX) {
        this.#watchdogHistory.length = WATCHDOG_HISTORY_MAX;
      }
      this.#watchdogExpanded = false;
      this.#watchdog_el?.classList.remove('terminal-watchdog-expanded');
      const bubble = this.#watchdog_el?.querySelector('.terminal-watchdog-bubble');
      if (bubble) {
        bubble.textContent = text;
      }
      this.#watchdog_el?.classList.add('terminal-watchdog-peek');
      if (this.#watchdogDismissTimer !== null) {
        clearTimeout(this.#watchdogDismissTimer);
      }
      this.#watchdogDismissTimer = setTimeout(() => this.#hideWatchdog(), Math.min(24000, Math.max(9000, text.length * 45)));
    } catch (err) {
      logger.error('watchdog', err);
    } finally {
      this.#watchdogBusy = false;
    }
  }

  #hideWatchdog() {
    this.#watchdogExpanded = false;
    this.#watchdog_el?.classList.remove('terminal-watchdog-peek', 'terminal-watchdog-expanded');
    if (this.#watchdogDismissTimer !== null) {
      clearTimeout(this.#watchdogDismissTimer);
      this.#watchdogDismissTimer = null;
    }
  }

  // Never calls the AI, and never touches the terminal/agent conversation — toggles the bubble
  // in place to show the watchdog's own message history (#watchdogHistory). Click again (or a
  // new stimulus) to collapse.
  #onClickWatchdog() {
    if (this.#watchdogExpanded) {
      this.#hideWatchdog();
      return;
    }
    if (this.#watchdogDismissTimer !== null) {
      clearTimeout(this.#watchdogDismissTimer);
      this.#watchdogDismissTimer = null;
    }
    this.#watchdogExpanded = true;
    this.#watchdog_el?.classList.add('terminal-watchdog-peek', 'terminal-watchdog-expanded');
    const bubble = this.#watchdog_el?.querySelector('.terminal-watchdog-bubble');
    if (!bubble) {
      return;
    }
    if (this.#watchdogHistory.length === 0) {
      bubble.textContent = i18n.t('terminal.watchdog.historyEmpty', 'No messages yet.');
      return;
    }
    bubble.replaceChildren(...this.#watchdogHistory.map(entry => parseHTML(renderWatchdogHistoryItem(entry.stim.label, entry.text))));
  }

  #onClickAIHelp() {
    const popup = this.#aiHelpPopup_el;
    if (!popup) {
      return;
    }
    const isActive = popup.classList.contains('terminal-ai-help-popup-active');
    if (isActive) {
      popup.classList.remove('terminal-ai-help-popup-active');
    } else {
      if (!popup.dataset['initialized']) {
        popup.append(
          parseHTML(`<div class='terminal-ai-help-popup-title'>${i18n.t('terminal.ai.helpTitle', 'Tips to save tokens')}</div>`),
          parseHTML(
            "<ul class='terminal-ai-help-popup-list'>" +
              `<li>${i18n.t('terminal.ai.helpTip1', 'One topic per conversation — start a new one for each task.')}</li>` +
              `<li>${i18n.t('terminal.ai.helpTip2', 'History is auto-compressed when context fills up, but shorter conversations always cost fewer tokens.')}</li>` +
              `<li>${i18n.t('terminal.ai.helpTip3', 'Be specific and concise — vague prompts waste tokens and give worse results.')}</li>` +
              `<li>${i18n.t('terminal.ai.helpTip4', 'Delete old conversations you no longer need.')}</li>` +
              `<li>${i18n.t('terminal.ai.helpTip5', 'Attach files only when strictly necessary.')}</li>` +
              '</ul>',
          ),
        );
        popup.dataset['initialized'] = '1';
      }
      popup.classList.add('terminal-ai-help-popup-active');
    }
  }

  #onClickToggleSyspromptPanel() {
    const panel = this.#aiSyspromptPanel_el;
    const btn = this.el.querySelector('.terminal-ai-sysprompt-btn');
    if (!panel) {
      return;
    }
    const isActive = panel.classList.contains('terminal-ai-sysprompt-panel-active');
    if (isActive) {
      panel.classList.remove('terminal-ai-sysprompt-panel-active');
      btn?.classList.remove('terminal-ai-sysprompt-btn-active');
    } else {
      panel.classList.add('terminal-ai-sysprompt-panel-active');
      btn?.classList.add('terminal-ai-sysprompt-btn-active');
      this.#aiSyspromptTextarea_el?.focus();
    }
  }

  #onInputSysprompt() {
    const convId = this.#activeConvId;
    if (convId === null) {
      return;
    }
    const text = this.#aiSyspromptTextarea_el?.value ?? '';
    this.saveConvSystemPrompt(convId, text);
  }

  #syncSyspromptPanel() {
    const textarea = this.#aiSyspromptTextarea_el;
    if (!textarea) {
      return;
    }
    const convId = this.#activeConvId;
    if (convId === null) {
      textarea.value = '';
      textarea.disabled = true;
    } else {
      textarea.value = this.getConvSystemPrompt(convId);
      textarea.disabled = false;
    }
  }

  // Restores the provider/model/reasoning this conversation last used, falling back to
  // whatever's currently selected (the global "last used anywhere" default) for a
  // conversation that never explicitly changed any of them. Call on every conversation
  // switch, alongside #syncSyspromptPanel.
  #syncAIRunSettingsForConv(convId: string | null) {
    const settings = convId !== null ? this.getConvAISettings(convId) : null;
    const providerSelectEl = this.#aiProviderSelect_el;
    if (providerSelectEl && settings?.provider && providerSelectEl.value !== settings.provider) {
      providerSelectEl.value = settings.provider;
      // Full reload — provider actually changed, so the model list itself is different
      // and needs (re)fetching. #resetAIModelSelector/#loadAIModels read #activeConvId
      // directly and already prefer this conversation's saved model once they run.
      this.#applyAIProvider(settings.provider);
    } else {
      // Provider unchanged (the common case, most conversations share one) — apply just
      // the remembered model on top of whatever's already loaded, without clearing/refetching
      // the whole (possibly already-cached) options list the way #resetAIModelSelector would.
      const modelSelectEl = this.#aiModelSelect_el;
      const targetModel = settings?.model ?? '';
      if (modelSelectEl && targetModel && modelSelectEl.value !== targetModel) {
        if (!Array.from(modelSelectEl.options).some(opt => opt.value === targetModel)) {
          const opt = document.createElement('option');
          opt.value = targetModel;
          opt.textContent = targetModel;
          modelSelectEl.appendChild(opt);
        }
        modelSelectEl.value = targetModel;
        this.#applyAIModel(targetModel);
      }
    }
    this.#setAIReasoning(settings?.reasoning || getStorageLocalItem('terminal_ai_reasoning', '') || '');
  }

  #onClickNewAIConv() {
    this.#saveCurrentScreenSnapshot();
    this.screen.clean();
    this.#aiInputHistory = [];
    this.#searchHistoryIter = 0;
    this.#searchHistoryQuery = '';
    this.createAIConversation(i18n.t('terminal.ai.newConversation', 'New conversation'));
    this.#syncSyspromptPanel();
    this.#syncAIRunSettingsForConv(this.#activeConvId);
    this.screen.print(
      i18n.t('terminal.ai.experimentalWarning', 'This mode is experimental; use it with extreme caution.'),
      false,
      'line-warning',
    );
    this.screen.print(
      i18n.t('terminal.ai.privacyWarning', 'Privacy notice: conversations are stored in browser storage and can be read by anyone with access to this computer.'),
      false,
      'line-warning',
    );
    this.screen.preventLostInputFocus();
  }

  #onClickAIConvList(ev: MouseEvent) {
    if (!(ev.target instanceof HTMLElement)) {
      return;
    }
    const target: HTMLElement = ev.target;
    let isDelete = false;
    let convEl: HTMLElement | null = null;
    let cur: HTMLElement | null = target;
    while (cur && !cur.classList.contains('terminal-ai-conv-list')) {
      if (cur.classList.contains('terminal-ai-conv-delete')) {
        isDelete = true;
      }
      if (cur.classList.contains('terminal-ai-conv-item')) {
        convEl = cur;
        break;
      }
      // $FlowFixMe[incompatible-type]
      cur = cur.parentElement;
    }
    if (!convEl) {
      return;
    }
    const convId = convEl.dataset['convId'];
    if (!convId) {
      return;
    }
    if (isDelete) {
      ev.stopPropagation();
      // Refuse to delete a conversation with an agent run still in flight (in the
      // background or, if it's the active one, live) — deleting it out from under
      // the run would resurrect its storage keys once the run finishes and saves.
      if (this.#isConvBusy(convId)) {
        this.screen.print(
          i18n.t('terminal.ai.busyDeleteBlocked', "[!] Can't delete: this conversation still has an AI request running."),
          false,
          'line-warning',
        );
        return;
      }
      let convs = this.#getConversations();
      convs = convs.filter(c => c.id !== convId);
      this.#saveConversations(convs);
      removeStorageLocalItem(`terminal_ai_conv_${convId}`);
      removeStorageLocalItem(`terminal_ai_history_${convId}`);
      removeStorageLocalItem(`terminal_ai_sysprompt_${convId}`);
      removeStorageLocalItem(`terminal_ai_settings_${convId}`);
      removeStorageSessionItem(`terminal_ai_screen_${convId}`);
      this.#bgAIScreens.get(convId)?.destroy();
      this.#bgAIScreens.delete(convId);
      this.#mcpConfirmedServers.delete(convId);
      this.#activeLiveEls.delete(convId);
      if (this.#activeConvId === convId) {
        const nextId = convs.length > 0 ? convs[0].id : null;
        this.#activeConvId = nextId;
        setStorageSessionItem('terminal_ai_active_conv', nextId, err => this.screen.printError(err));
        this.screen.clean();
        if (nextId !== null) {
          this.#loadAIHistory(nextId);
          this.#activateConvScreen(nextId);
        } else {
          this.#aiInputHistory = [];
          this.#searchHistoryIter = 0;
          this.#searchHistoryQuery = '';
        }
        this.#syncInputDisabled();
        this.#updateAIIdleEffect();
        this.#syncSyspromptPanel();
        this.#syncAIRunSettingsForConv(nextId);
      }
      this.#renderAIConvList();
    } else if (convId !== this.#activeConvId) {
      this.#saveCurrentScreenSnapshot();
      this.#activeConvId = convId;
      setStorageSessionItem('terminal_ai_active_conv', convId, err => this.screen.printError(err));
      this.#loadAIHistory(convId);
      this.screen.clean();
      this.#activateConvScreen(convId);
      this.#renderAIConvList();
      this.#updateAIIdleEffect();
      this.#syncSyspromptPanel();
      this.#syncAIRunSettingsForConv(convId);
      this.screen.preventLostInputFocus();
    }
  }

  getActiveConvId(): string | null {
    return this.#activeConvId;
  }

  getConvMessages(id: string): Array<AIMessage> {
    return getStorageLocalItem(`terminal_ai_conv_${id}`, []);
  }

  saveConvMessages(id: string, messages: Array<AIMessage>) {
    setStorageLocalItem(`terminal_ai_conv_${id}`, messages, err => this.screen.printError(err));
  }

  getConvSystemPrompt(id: string): string {
    return getStorageLocalItem(`terminal_ai_sysprompt_${id}`, '');
  }

  saveConvSystemPrompt(id: string, text: string) {
    if (text) {
      setStorageLocalItem(`terminal_ai_sysprompt_${id}`, text, err => this.screen.printError(err));
    } else {
      removeStorageLocalItem(`terminal_ai_sysprompt_${id}`);
    }
  }

  getConvAISettings(id: string): AIConvSettings {
    return getStorageLocalItem(`terminal_ai_settings_${id}`, {provider: '', model: '', reasoning: ''});
  }

  // Merges a single field so callers don't need to read-modify-write the whole record.
  saveConvAISetting(id: string, field: 'provider' | 'model' | 'reasoning', value: string) {
    const settings = this.getConvAISettings(id);
    settings[field] = value;
    setStorageLocalItem(`terminal_ai_settings_${id}`, settings, err => this.screen.printError(err));
  }

  updateConvName(id: string, name: string) {
    const convs = this.#getConversations();
    const conv = convs.find(c => c.id === id);
    if (conv) {
      conv.name = name;
      this.#saveConversations(convs);
      this.#renderAIConvList();
    }
  }

  #updateAIIdleEffect() {
    if (this.#isAIMode && this.#activeConvId === null) {
      this.el.classList.add('terminal-ai-no-conv');
    } else {
      this.el.classList.remove('terminal-ai-no-conv');
    }
  }

  createAIConversation(name: string): string {
    const id = `conv_${Date.now()}_${Math.floor(Math.random() * 10000)}`;
    const convs = this.#getConversations();
    convs.unshift({id, name, createdAt: Date.now()});
    this.#saveConversations(convs);
    this.#activeConvId = id;
    setStorageSessionItem('terminal_ai_active_conv', id, err => this.screen.printError(err));
    this.#renderAIConvList();
    this.#syncInputDisabled();
    this.#updateAIIdleEffect();
    return id;
  }

  addPendingAttachment(att: AIAttachment) {
    const index = this.#pendingAttachments.push(att) - 1;
    this.screen.addAttachmentPreview(att, index);
  }

  #removeAttachmentAt(index: number) {
    this.#pendingAttachments.splice(index, 1);
    this.screen.clearAttachmentPreviews();
    this.#pendingAttachments.forEach((att, i) => {
      this.screen.addAttachmentPreview(att, i);
    });
  }

  #clearPendingAttachments() {
    this.#pendingAttachments = [];
    this.screen.clearAttachmentPreviews();
  }

  #onClickAttachFile() {
    if (!this.#isAIMode) {
      return;
    }
    file2attachment()
      .then(att => {
        this.addPendingAttachment(att);
        this.doShow().then(() => this.screen.preventLostInputFocus());
      })
      .catch(() => {
        this.doShow().then(() => this.screen.preventLostInputFocus());
      });
  }

  #onScreenshotViewport() {
    if (!this.#isAIMode) {
      return;
    }
    captureScreenshot(this, null)
      .then(base64 => {
        const att: AIAttachment = {name: 'screenshot.png', media_type: 'image/png', data: base64};
        this.addPendingAttachment(att);
        this.doShow().then(() => this.screen.preventLostInputFocus());
      })
      .catch(() => {
        this.doShow().then(() => this.screen.preventLostInputFocus());
      });
  }

  #onScreenshotPick() {
    if (!this.#isAIMode) {
      return;
    }
    this.el.style.visibility = 'hidden';
    elementPicker()
      .then(element => captureScreenshot(this, element))
      .then(base64 => {
        this.el.style.visibility = '';
        const att: AIAttachment = {name: 'screenshot.png', media_type: 'image/png', data: base64};
        this.addPendingAttachment(att);
        this.doShow().then(() => this.screen.preventLostInputFocus());
      })
      .catch(() => {
        this.el.style.visibility = '';
        this.doShow().then(() => this.screen.preventLostInputFocus());
      });
  }

  // eslint-disable-next-line no-unused-vars
  async onAIModeInput(input: string, attachments: Array<AIAttachment>): Promise<> {
    this.screen.printError(i18n.t('terminal.ai.notConnected', 'AI not connected. Use "ai connect" first.'));
  }

  onCoreClick(ev: MouseEvent) {
    const helpPopup = this.#aiHelpPopup_el;
    const clickTarget = ev.target;
    if (
      helpPopup &&
      helpPopup.classList.contains('terminal-ai-help-popup-active') &&
      clickTarget instanceof HTMLElement &&
      !helpPopup.contains(clickTarget) &&
      !clickTarget.closest('.terminal-ai-help-btn')
    ) {
      helpPopup.classList.remove('terminal-ai-help-popup-active');
    }
    const reasoningMenu = this.#aiReasoningMenu_el;
    if (
      reasoningMenu &&
      reasoningMenu.classList.contains('terminal-ai-reasoning-menu-active') &&
      clickTarget instanceof HTMLElement &&
      !reasoningMenu.contains(clickTarget) &&
      !clickTarget.closest('.terminal-ai-reasoning-btn')
    ) {
      reasoningMenu.classList.remove('terminal-ai-reasoning-menu-active');
    }
    if (
      this.busyTooltip_el &&
      ev.target instanceof HTMLElement &&
      (this.busyTooltip_el === ev.target || this.busyTooltip_el.contains(ev.target))
    ) {
      this.doShow().catch(() => {
        // Do nothing
      });
    } else if (
      // Auto-Hide: use composedPath() so DOM mutations in earlier handlers don't
      // cause ev.target to appear detached and falsely trigger hide.
      this.el &&
      !ev.composedPath().includes(this.el) &&
      this.#isTerminalVisible() &&
      !this.#config.maximized &&
      !this.#config.pinned
    ) {
      this.doHide();
    } else if (clickTarget instanceof HTMLElement) {
      const copyTarget = clickTarget.closest('.agent-copy');
      if (copyTarget instanceof HTMLElement) {
        this.#onClickAgentCopy(copyTarget);
      } else if (clickTarget.classList.contains('o_terminal_cmd')) {
        this.#onClickTerminalCommand(clickTarget);
      }
    }
  }
  #onCoreKeyDown(this: Terminal, ev: KeyboardEvent) {
    // Don't crash when press keys!
    try {
      if (ev.keyCode === keyCode.ESCAPE && this.#isTerminalVisible() && isEmpty(this.screen.getQuestionActive())) {
        this.doHide();
      } else {
        const keybind = processKeybind(ev);
        const keybind_str = JSON.stringify(keybind);
        const keybind_cmds = this.#config.shortcuts[keybind_str];
        if (keybind_cmds) {
          this.execute(keybind_cmds, false, true);
          ev.preventDefault();
        }
      }
    } catch (_err) {
      // Do nothing
    }
  }
  #onCoreBeforeUnload(ev: BeforeUnloadEvent) {
    this.#saveCurrentScreenSnapshot();
    const jobs = this.#shell.getActiveJobs();
    if (jobs.length) {
      if (jobs.length === 1 && (!jobs[0] || ['reload', 'login'].indexOf(jobs[0].cmdInfo.cmdName) !== -1)) {
        return;
      }
      ev.preventDefault();
      ev.returnValue = '';
      this.screen.print(
        i18n.t(
          'terminal.close.prevented',
          'The terminal has prevented the current tab from closing due to unfinished tasks:',
        ),
      );
      this.screen.print(jobs.map(item => `${item.cmdInfo.cmdName} <small><i>${item.cmdInfo.cmdRaw}</i></small>`));
      this.doShow();
    }
  }
}
