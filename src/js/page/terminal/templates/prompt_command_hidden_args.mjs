// @flow strict
// Copyright  Alexandre Díaz <dev@redneboa.es>
// License MIT (https://opensource.org/license/mit).

import encodeHTML from '@terminal/utils/encode_html';

export default function (prompt: string, cmd: string): string {
  return `<span class='terminal-cmd-prompt'>${encodeHTML(prompt)}</span> ${encodeHTML(cmd.split(' ')[0])} *****`;
}
