// @flow strict
// License MIT (https://opensource.org/license/mit).

// Keep unfinished strings and comments visible while editing, even inside blocks.
const tokens =
  /\/\/[^\n]*|"(?:\\.|[^"\\\n])*"?|'(?:\\.|[^'\\\n])*'?|\$\w+|\b(?:if|else|for|while|function|return|break|continue|true|false|null)\b/g;

export default function initMultiline(input: HTMLTextAreaElement) {
  const code = document.createElement('div');
  const lines = document.createElement('div');
  code.className = 'terminal-code';
  lines.className = 'terminal-lines';
  code.setAttribute('aria-hidden', 'true');
  lines.setAttribute('aria-hidden', 'true');
  input.after(code, lines);

  function syncScroll() {
    code.scrollTop = lines.scrollTop = input.scrollTop;
    code.scrollLeft = input.scrollLeft;
  }

  function render() {
    const source = input.value;
    const fragment = document.createDocumentFragment();
    let offset = 0;
    for (const match of source.matchAll(tokens)) {
      const token = match[0];
      const span = document.createElement('span');
      const color = token.startsWith('/')
        ? 'muted'
        : token.startsWith('$')
          ? 'info'
          : /^['"]/.test(token)
            ? 'success'
            : 'warning';
      span.style.color = `color-mix(in srgb, var(--terminal-color-${color}) 70%, var(--terminal-color-light))`;
      span.textContent = token;
      fragment.append(source.slice(offset, match.index), span);
      offset = match.index + token.length;
    }
    fragment.append(source.slice(offset), '\u200b');
    code.replaceChildren(fragment);
    lines.textContent = source
      .split('\n')
      .map((_, i) => i + 1)
      .join('\n');
    syncScroll();
  }

  // Match the visible text area even when native scrollbars take up space.
  new ResizeObserver(() => {
    code.style.width = `calc(${input.clientWidth}px - 5ch)`;
    code.style.height = lines.style.height = `${input.clientHeight}px`;
    syncScroll();
  }).observe(input);
  input.addEventListener('input', render);
  input.addEventListener('scroll', syncScroll);
  input.addEventListener('keydown', ev => {
    if (ev.key !== 'Tab' && ev.key !== 'Enter') return;
    if (ev.isComposing || ev.altKey || ev.metaKey) return;
    if (ev.ctrlKey) {
      if (ev.key === 'Enter') ev.preventDefault();
      return;
    }
    const before = input.value.slice(0, input.selectionStart);
    const line = before.slice(before.lastIndexOf('\n') + 1);
    let insert = '  ';
    if (ev.key === 'Enter') {
      insert = line.slice(0, line.search(/\S|$/)) + (/[{[(]\s*$/.test(line) ? '  ' : '');
      if (!insert) return;
      insert = '\n' + insert;
    } else if (ev.shiftKey || input.selectionStart !== input.selectionEnd) {
      return;
    }
    ev.preventDefault();
    // Preserve native undo where supported.
    if (!document.execCommand('insertText', false, insert)) {
      // $FlowFixMe[prop-missing] Flow omits setRangeText from HTMLTextAreaElement.
      input.setRangeText(insert, input.selectionStart, input.selectionEnd, 'end');
      render();
    }
  });
  render();
}
