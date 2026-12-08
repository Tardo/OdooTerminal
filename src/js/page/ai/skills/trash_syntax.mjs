// @flow strict
// Copyright  Alexandre Díaz <dev@redneboa.es>
// License MIT (https://opensource.org/license/mit).

import {buildScriptingPrompt} from '@ai/prompts/trash';
import type {SkillDef} from '@ai/skills/__all__';


const skill: SkillDef = {
  name: 'trash-syntax',
  description: 'TraSH 2.3.0 scripting: control flow, functions/closures, callbacks ($fn vs $$fn), stdlib 2.0.0 (arrays, dicts, strings, math, time, encoding, network), examples.',
  content: (): string => buildScriptingPrompt(),
};

export default skill;
