// @flow strict
// Copyright  Alexandre Díaz <dev@redneboa.es>
// License MIT (https://opensource.org/license/mit).

import i18n from 'i18next';

export const SHIELD_CLASS = 'terminal-ai-shield';

const ALLOWED_SELECTOR = `.o_terminal, .o_terminal-busy-tooltip, .terminal-graphics-window, .${SHIELD_CLASS}-panel`;
// 'input', 'change' and 'focus' are left out: the browser marks them as trusted even when the agent causes them
const BLOCKED_EVENTS = [
  'pointerdown',
  'pointerup',
  'mousedown',
  'mouseup',
  'click',
  'auxclick',
  'dblclick',
  'contextmenu',
  'touchstart',
  'touchend',
  'dragstart',
  'drop',
  'keydown',
  'keypress',
  'keyup',
  'beforeinput',
  'paste',
  'cut',
];

export type UIShield = {
  setAction: (text: string) => void,
  setStep: (text: string) => void,
  setHidden: (hidden: boolean) => void,
  remove: () => void,
};

/**
 * Blocks the user interaction with Odoo while the AI agent works, and shows what it is doing.
 * The terminal stays usable: the agent's questions are answered there.
 */
export default function showUIShield(onStop: () => void, onOpenTerminal: () => void): UIShield {
  const start = Date.now();
  const overlay = document.createElement('div');
  overlay.className = SHIELD_CLASS;
  const panel = document.createElement('div');
  panel.className = `${SHIELD_CLASS}-panel`;
  panel.setAttribute('role', 'region');
  panel.setAttribute('aria-label', i18n.t('cmdAI.shield.title', 'The AI is working'));

  const newLine = (name: string): HTMLElement => {
    const line = document.createElement('div');
    line.className = `${SHIELD_CLASS}-${name}`;
    panel.append(line);
    return line;
  };
  const title = newLine('title');
  title.textContent = i18n.t('cmdAI.shield.title', 'The AI is working');
  const elapsed = document.createElement('span');
  title.append(' ', elapsed);
  const step = newLine('step');
  const action = newLine('action');
  action.setAttribute('aria-live', 'polite');
  newLine('hint').textContent = i18n.t(
    'cmdAI.shield.hint',
    'Odoo is locked so nothing changes meanwhile. If you unlock it, what you do can alter the result.',
  );
  const buttons = newLine('buttons');

  let agentClick = false;
  const onEvent = (ev: Event) => {
    if (!ev.isTrusted) {
      if (ev.type === 'click') {
        // A click made by the agent on a label triggers a trusted one on its input, in the same call
        agentClick = true;
        queueMicrotask(() => {
          agentClick = false;
        });
      }
      return;
    }
    if (ev.type === 'click' && agentClick) {
      return;
    }
    if (ev.target instanceof Element && ev.target.closest(ALLOWED_SELECTOR) !== null) {
      return;
    }
    ev.stopImmediatePropagation();
    // Keep the browser shortcuts (reload, dev tools...)
    const isShortcut = ev instanceof KeyboardEvent && (ev.ctrlKey || ev.metaKey || /^F\d+$/.test(ev.key));
    if (!isShortcut) {
      ev.preventDefault();
    }
  };

  const timer = setInterval(() => {
    elapsed.textContent = `(${Math.round((Date.now() - start) / 1000)}s)`;
  }, 1000);
  const remove = () => {
    clearInterval(timer);
    for (const name of BLOCKED_EVENTS) {
      window.removeEventListener(name, onEvent, true);
    }
    overlay.remove();
  };

  const addButton = (name: string, label: string, onClick: (btn: HTMLButtonElement) => void) => {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = `${SHIELD_CLASS}-${name}`;
    btn.textContent = label;
    btn.addEventListener('click', (ev: MouseEvent) => {
      // Clicks outside the terminal hide it
      ev.stopPropagation();
      onClick(btn);
    });
    buttons.append(btn);
  };
  addButton('open', i18n.t('cmdAI.shield.open', 'Open terminal'), onOpenTerminal);
  addButton('stop', i18n.t('cmdAI.shield.stop', 'Stop'), btn => {
    btn.disabled = true;
    btn.textContent = i18n.t('cmdAI.shield.stopping', 'Stopping...');
    onStop();
  });
  addButton('unlock', i18n.t('cmdAI.shield.unlock', 'Unlock'), remove);

  for (const name of BLOCKED_EVENTS) {
    window.addEventListener(name, onEvent, {capture: true, passive: false});
  }
  overlay.append(panel);
  document.body?.append(overlay);

  return {
    setAction: text => {
      action.textContent = text;
    },
    setStep: text => {
      step.textContent = text;
    },
    // Only visually: the interaction stays blocked
    setHidden: hidden => {
      overlay.style.visibility = hidden ? 'hidden' : '';
    },
    remove,
  };
}
