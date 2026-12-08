// @flow strict
// Copyright  Alexandre Díaz <dev@redneboa.es>
// License MIT (https://opensource.org/license/mit).

import type {SkillDef} from '@ai/skills/__all__';


const content: string =
  '# SKILL: OdooTerminal (the extension you run in)\n' +
  'Browser WebExtension (Firefox, Chrome, Edge) that adds a terminal to Odoo 11–20, backend and website (`help` lists what the current page supports). It only uses the tools the Odoo framework already provides and never patches Odoo classes, so some commands vary by Odoo version. Everything runs with the logged-in user\'s session and access rights.\n' +
  '\n' +
  '## Using it\n' +
  '- Toggle the terminal: CTRL + , (default; remap in the browser\'s extension shortcuts page) or the extension toolbar icon.\n' +
  '- `help` lists commands; `help -c <cmd>` shows one; `help --category <name>` filters by category.\n' +
  '- TraSH: the terminal\'s own scripting language (no `eval`): variables, recordsets, loops, functions, stdlib. Recordsets from search/read/create can be edited in place and saved with `commit`.\n' +
  '- Helpers: $$RMOD (active model), $$RID (active record id), $$UID (user id), $$UNAME (user login).\n' +
  '- Aliases (`alias`), background jobs (`jobs`), remote scripts (`load`, `run`), terminal context (`context_term`), timing (`chrono`), export to a file (`exportfile`) or to a browser console variable (`exportvar`).\n' +
  '- Terminal context: extends the user context; by default active_test=false, so queries include archived records. It only affects terminal operations.\n' +
  '- The screen buffer keeps 750 lines: longer outputs are truncated on screen.\n' +
  '\n' +
  '## AI\n' +
  '- `ai connect` + AI mode (toolbar button): this agent. Providers: OpenAI-compatible (also Groq, Mistral, DeepSeek, Ollama, OpenRouter, xAI… via custom URL), Anthropic, Gemini, Cohere.\n' +
  '- Unsafe commands ask the user to confirm; screenshots and attachments too.\n' +
  '- `watchdog`: opt-in floating AI that reacts to page activity on its own.\n' +
  '- Custom skills and MCP servers are added in the Preferences page.\n' +
  '\n' +
  '## Preferences page (extension options)\n' +
  'Sections: AI models, AI, AI skills, AI watchdog, MCP servers, behaviour, command assistant, execution, init commands (run on every session, e.g. load scripts or declare aliases), shortcuts, terminal context, theme, trusted sites, developer zone, misc.\n';

const skill: SkillDef = {
  name: 'odoo-terminal',
  description: 'The OdooTerminal extension itself: features, usage, AI mode, preferences. Load to answer questions about the terminal/extension, not about Odoo data.',
  content: (): string => content,
};

export default skill;
