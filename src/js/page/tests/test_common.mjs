// @flow strict
// Copyright  Alexandre Díaz <dev@redneboa.es>
// License MIT (https://opensource.org/license/mit).

import describeCommandError from '@ai/utils/describe_command_error';
import doAction from '@odoo/base/do_action';
import getOdooVersion from '@odoo/utils/get_odoo_version';
import asyncSleep from '@terminal/utils/async_sleep';
import uniqueId from '@common/utils/unique_id';
import csvParse from '@terminal/utils/csv_parse';
import csvStringify from '@terminal/utils/csv';
import {benchStats} from '@odoo/commands/common/bench';
import {toTraSH} from '@odoo/commands/common/rpclog';
import TerminalTestSuite from './tests';

export default class TestCommon extends TerminalTestSuite {
  _orig_context: {[string]: mixed} = {};
  // Can't test 'lang'
  // Can't test 'reload'
  // Can't test 'debug'
  // Can't test 'post': No endpoint to test
  // Can't test 'jstest'
  // Can't test 'logout'

  /**
   * @override
   */
  async onBeforeTest(test_name: string): Promise<string> {
    const res = await super.onBeforeTest(arguments);
    if (test_name === 'test_context') {
      const context = await this.terminal.execute('context', false, true);
      this._orig_context = {...context};
    }
    return res;
  }

  /**
   * @override
   */
  async onAfterTest(test_name: string): Promise<string> {
    const res = await super.onAfterTest(arguments);
    if (test_name === 'test_context' || test_name === 'test_context_no_arg') {
      return this.terminal.execute(`context -o set -v ${JSON.stringify(this._orig_context)}`, false, true);
    }
    return res;
  }

  async test_create() {
    await this.terminal.execute('create -m res.company', false, true);
    await asyncSleep(800);
    this.assertTrue(this.isFormOpen());
    const recordset = (
      await this.terminal.execute(`create -m res.partner -v {name: '${uniqueId('This is a Test #')}'}`, false, true)
    );
    this.assertEqual(recordset.model, 'res.partner');
    this.assertEqual(recordset.length, 1);
  }

  async test_unlink() {
    const record = (
      await this.terminal.execute(`create -m res.partner -v {name: '${uniqueId('This is a Test #')}'}`, false, true)
    )[0];
    const res = await this.terminal.execute(`unlink -m res.partner -i ${record.id}`, false, true);
    this.assertTrue(res);
  }

  async test_write() {
    const record_a =
      await this.terminal.execute(`create -m res.partner -v {name: '${uniqueId('This is a Test #')}'}`, false, true);
    const record_b =
      await this.terminal.execute(`create -m res.partner -v {name: '${uniqueId('This is a Test #')}'}`, false, true);
    let res =
      await this.terminal.execute(
        `write -m res.partner -i ${record_a.id} -v {name: '${uniqueId('Other name Test #')}'}`,
        false,
        true,
      );
    this.assertTrue(res);
    res =
      await this.terminal.execute(
        `write -m res.partner -i "${record_a.id}, ${record_b.id}" -v {name: '${uniqueId('Other name Test #')}'}`,
        false,
        true,
      );
    this.assertTrue(res);
  }

  async test_search() {
    const res =
      await this.terminal.execute("search -m res.partner -f name -d [[id, >, 1]] -l 3 -of 2 -o 'id desc'", false, true);
    this.assertEqual(res.length, 3);
  }

  async test_call() {
    const res = await this.terminal.execute('call -m res.partner -c address_get -a [1]', false, true);
    this.assertNotEmpty(res);
  }

  async test_install() {
    await asyncSleep(10000);
    const res = await this.terminal.execute('install -m contacts', false, true);
    this.assertEqual(res[0]?.name, 'contacts');
    await asyncSleep(10000);
  }

  async test_upgrade() {
    await asyncSleep(10000);
    const res = await this.terminal.execute('upgrade -m contacts', false, true);
    this.assertEqual(res[0]?.name, 'contacts');
    await asyncSleep(10000);
  }

  async test_uninstall() {
    await asyncSleep(10000);
    const res = await this.terminal.execute('uninstall -m contacts --force', false, true);
    this.assertEqual(res?.name, 'contacts');
    await asyncSleep(10000);
  }

  async test_action() {
    const OdooVerMajor = getOdooVersion('major');
    this.assertTrue(typeof OdooVerMajor === 'number');

    let res = await this.terminal.execute('action -a 5', false, true);
    // $FlowFixMe[invalid-compare]
    // $FlowFixMe[invalid-compare]
    if (OdooVerMajor >= 17) {
      this.assertTrue(res !== null && typeof res !== 'undefined');
    } else {
      this.assertEqual(res.id, 5);
    }
    // $FlowFixMe[invalid-compare]
    // $FlowFixMe[invalid-compare]
    if (OdooVerMajor >= 14) {
      res = await this.terminal.execute('action -a base.action_res_company_form', false, true);
      // $FlowFixMe[invalid-compare]
      // $FlowFixMe[invalid-compare]
      if (OdooVerMajor >= 17) {
        this.assertTrue(res !== null && typeof res !== 'undefined');
      } else {
        this.assertEqual(res.id, 'base.action_res_company_form');
      }
      res =
        await this.terminal.execute(
          "action -a {type: 'ir.actions.act_window', res_model: 'res.partner', view_type: 'form', view_mode: 'form', views: [[false, 'form']], target: 'current', res_id: 1}",
          false,
          true,
        );
      this.assertNotEmpty(res);
    } else {
      res = await this.terminal.execute('action -a base.action_res_company_form', false, true);
      res =
        await this.terminal.execute(
          "action -a {type: 'ir.actions.act_window', res_model: 'res.partner', view_type: 'form', view_mode: 'form', views: [[false, 'form']], target: 'current', res_id: 1}",
          false,
          true,
        );

      this.assertEqual(res.res_model, 'res.partner');
      this.assertEqual(res.res_id, 1);
    }
  }

  async test_whoami() {
    const res = await this.terminal.execute('whoami', false, true);
    this.assertEqual(res?.login, 'admin');
  }

  async test_qview() {
    const res = await this.terminal.execute(
      `qview -a "<t t-name='tm.test'><b class='tm_qview'><t t-esc='1+1'/></b></t>" -r tm.test`,
      false,
      true,
    );
    this.assertTrue(res.includes('tm_qview'));
    this.assertTrue(res.includes('2'));
  }

  async test_caf() {
    const res = await this.terminal.execute('caf -m res.partner -f type -fi {searchable: true}', false, true);
    this.assertNotEmpty(res.type);
    this.assertEmpty(res.id);
  }

  async test_cam() {
    let res = await this.terminal.execute('cam -m res.partner -o create', false, true);
    this.assertTrue(res);
    res = await this.terminal.execute('cam -m res.partner -o unlink', false, true);
    this.assertTrue(res);
    res = await this.terminal.execute('cam -m res.partner -o write', false, true);
    this.assertTrue(res);
    res = await this.terminal.execute('cam -m res.partner -o read', false, true);
    this.assertTrue(res);
  }

  async test_cron() {
    const res = await this.terminal.execute('cron -a', false, false);
    this.assertNotEmpty(res);
    // Cells escaped only once: dates must not show '&#45;'
    await new Promise(resolve => window.requestAnimationFrame(resolve));
    this.assertFalse(this.terminal.screen.getContent().includes('&amp;#'));
  }

  async test_bench() {
    const res = await this.terminal.execute('bench -c "now" -n 3', false, true);
    this.assertTrue(res.min <= res.max);
    const times = Array.from({length: 20}, (_, i) => 20 - i);
    this.assertEqual(JSON.stringify(benchStats(times)), JSON.stringify({min: 1, max: 20, avg: 10.5, p95: 19}));
    this.assertEqual(JSON.stringify(benchStats([7])), JSON.stringify({min: 7, max: 7, avg: 7, p95: 7}));
  }

  async test_import() {
    const name = `${uniqueId('Import Test #')}_${Date.now()}`;
    const ids = await this.terminal.execute(`import -m res.partner -c ${JSON.stringify(`name\n${name}`)}`, false, true);
    this.assertEqual(ids.length, 1);
    const count = await this.terminal.execute(`count -m res.partner -d [['name', '=', '${name}']]`, false, true);
    this.assertEqual(count, 1);
  }

  async test_csv_parse() {
    this.assertEqual(
      JSON.stringify(csvParse('name,note\n"Doe, John","say ""hi""\nbye"\r\nAnn,\n')),
      JSON.stringify([
        ['name', 'note'],
        ['Doe, John', 'say "hi"\nbye'],
        ['Ann', ''],
      ]),
    );
    // Reads what the writer writes
    const items: Array<{[string]: mixed}> = [
      {a: 'x;y', b: 'q"z'},
      {a: '1', b: 'line\nbreak'},
    ];
    this.assertEqual(
      JSON.stringify(csvParse(csvStringify(items, true, ';'), ';')),
      JSON.stringify([
        ['a', 'b'],
        ['x;y', 'q"z'],
        ['1', 'line\nbreak'],
      ]),
    );
  }

  async test_rpclog() {
    await this.terminal.execute('rpclog -o clear', false, true);
    await this.terminal.execute('rpclog -o start', false, true);
    await this.terminal.execute('search -m res.partner -f name -d [["id", "=", 1]]', false, true);
    await this.terminal.execute('rpclog -o stop', false, true);
    const log = await this.terminal.execute('rpclog', false, true);
    this.assertTrue(log.some(entry => entry.model === 'res.partner'));
    const script = await this.terminal.execute('rpclog -o script', false, true);
    this.assertTrue(script.includes('call -m res.partner'));
    // Drops the context and the empty kwargs
    this.assertEqual(
      toTraSH([
        {
          model: 'res.partner',
          method: 'read',
          args: [[1], ['name']],
          kwargs: {context: {lang: 'es'}},
          ms: 1,
          error: false,
        },
        {model: 'res.users', method: 'search', args: [[]], kwargs: {limit: 2, context: {}}, ms: 1, error: false},
      ]),
      'call -m res.partner -c read -a [[1],["name"]]\ncall -m res.users -c search -a [[]] -k {"limit":2}',
    );
  }


  async test_lastseen() {
    // Only test that can be called
    await this.terminal.execute('lastseen', false, true);
  }

  async test_read() {
    const res = await this.terminal.execute('read -m res.partner -i 1 -f type', false, true);
    this.assertEqual(res[0]?.id, 1);
    this.assertNotEmpty(res[0]?.type);
    this.assertEmpty(res[0]?.display_name);
  }

  async test_context() {
    let res = await this.terminal.execute('context', false, true);
    this.assertIn(res, 'uid');
    res = await this.terminal.execute('context -o read', false, true);
    this.assertIn(res, 'uid');
    // At the moment operations with the context are not possible in legacy mode
    const OdooVerMajor = getOdooVersion('major');
    this.assertTrue(typeof OdooVerMajor === 'number');
    // $FlowFixMe[invalid-compare]
    // $FlowFixMe[invalid-compare]
    if (OdooVerMajor < 15) {
      res = await this.terminal.execute("context -o write -v {test_key: 'test_value'}", false, true);
      this.assertIn(res, 'test_key');
      res = await this.terminal.execute("context -o set -v {test_key: 'test_value_change'}", false, true);
      this.assertEqual(res.test_key, 'test_value_change');
      res = await this.terminal.execute('context -o delete -v test_key', false, true);
      this.assertNotIn(res, 'test_key');
    }
  }

  async test_version() {
    const res = await this.terminal.execute('version', false, true);
    this.assertTrue(res.length > 0);
  }

  async test_uhg() {
    const res = await this.terminal.execute('uhg -g base.group_user', false, true);
    this.assertTrue(res);
  }

  async test_dblist() {
    let res = await this.terminal.execute('dblist', false, true);
    this.assertNotEmpty(res);

    res = await this.terminal.execute('dblist --only-active', false, true);
    this.assertEqual(typeof res, 'string');
  }

  async test_tour() {
    // This test is incomplete to avoid page reloads
    const res = await this.terminal.execute('tour', false, true);
    this.assertNotEmpty(res !== null && typeof res !== 'undefined');
  }

  async test_json() {
    const res =
      await this.terminal.execute(
        "json -e '/web/action/load' -d {'action_id': 'base.paper_format_action'}",
        false,
        true,
      );
    this.assertEqual(res.xml_id, 'base.paper_format_action');
  }

  async test_depends() {
    const res = await this.terminal.execute('depends -m base', false, true);
    this.assertNotEmpty(res);
    this.assertTrue(res.some(module => module.name === 'mail'), 'Dependencies must include applications');
  }

  async test_ual() {
    const res = await this.terminal.execute('ual', false, true);
    this.assertTrue(res !== null && typeof res !== 'undefined');
  }

  async test_count() {
    const res = await this.terminal.execute('count -m res.partner', false, true);
    this.assertTrue(res > 0);
    const resb = await this.terminal.execute("count -m res.partner -d [['type', '=', 'contact']]", false, true);
    this.assertTrue(resb <= res);
  }

  async test_ref() {
    const res = await this.terminal.execute('ref -x base.main_company,base.model_res_partner', false, true);
    this.assertNotEmpty(res);
    this.assertEqual(res.length, 2);
  }

  async test_rpc() {
    const res =
      await this.terminal.execute(
        "rpc -o {route: '/jsonrpc', params: {service: 'common', method: 'version', args: []}}",
        false,
        true,
      );
    this.assertNotEmpty(res.server_version);
  }

  async test_metadata() {
    const res = await this.terminal.execute('metadata -m res.partner -i 1', false, true);
    this.assertNotEmpty(res);
    this.assertEqual(res.xmlid, 'base.main_partner');
  }

  async test_barcode() {
    const version = getOdooVersion('major');
    const modern = typeof version === 'number' && version >= 20;
    const edit = modern ? 'OCDEDIT' : 'O-CMD.EDIT';
    const discard = modern ? 'OCDDISC' : 'O-CMD.DISCARD';
    let res = await this.terminal.execute('barcode -o info', false, true);
    this.assertNotEmpty(res);
    this.assertTrue(res.some(line => line.includes(edit)));
    await this.terminal.execute('view -m res.company -i 1', false, true);
    await asyncSleep(2500);
    res = await this.terminal.execute(`barcode -o send -d '${edit}'`, false, true);
    this.assertNotEmpty(res);
    res = await this.terminal.execute(`barcode -o send -d ['${discard}','${edit}','${discard}']`, false, true);
    this.assertNotEmpty(res);
  }

  async test_url() {
    await this.terminal.execute('view res.partner 1', false, true);
    let res = await this.terminal.execute('url', false, true);
    this.assertNotEmpty(res);
    const OdooVerMajor = getOdooVersion('major');
    this.assertTrue(typeof OdooVerMajor === 'number');
    // $FlowFixMe[invalid-compare]
    // $FlowFixMe[invalid-compare]
    if (OdooVerMajor < 18) {
      res = await this.terminal.execute('url -s hash -k model', false, true);
      this.assertNotEmpty(res);
    } else {
      res = await this.terminal.execute('url -s href', false, true);
      this.assertNotEmpty(res);
    }

  }

  async test_info() {
    let res = await this.terminal.execute('info -ui', false, true);
    this.assertTrue(res > 0);
    res = await this.terminal.execute('info -ul', false, true);
    this.assertEqual(res, 'admin');
    await this.terminal.execute('view res.partner 7', false, true);
    await asyncSleep(2500);
    res = await this.terminal.execute('info -ai', false, true);
    this.assertEqual(res, 7);
    res = await this.terminal.execute('info -am', false, true);
    this.assertEqual(res, 'res.partner');
  }

  async test_helpers() {
    let res = await this.terminal.execute('$$UID', false, true);
    this.assertTrue(res > 0);
    res = await this.terminal.execute('$$UNAME', false, true);
    this.assertEqual(res, 'admin');
    await this.terminal.execute('view res.partner 1', false, true);
    await asyncSleep(2500);
    res = await this.terminal.execute('$$RMOD', false, true);
    this.assertEqual(res, 'res.partner');
    res = await this.terminal.execute('$$RID', false, true);
    this.assertEqual(res, 1);
    await this.terminal.execute('view res.partner 7', false, true);
    await asyncSleep(2500);
    res = await this.terminal.execute('$$RMOD', false, true);
    this.assertEqual(res, 'res.partner');
    res = await this.terminal.execute('$$RID', false, true);
    this.assertEqual(res, 7);
  }

  async test_active_record_defaults() {
    await this.terminal.execute('view res.partner 7', false, true);
    await asyncSleep(2500);
    // model and id are taken from the active record
    let res = await this.terminal.execute('read -f name', false, true);
    this.assertEqual(res.model, 'res.partner');
    this.assertEqual(res.length, 1);
    this.assertEqual(res[0].id, 7);
    res = await this.terminal.execute('search -f name -d [[id, =, 7]]', false, true);
    this.assertEqual(res.model, 'res.partner');
    this.assertEqual(res.length, 1);
    res = await this.terminal.execute('metadata', false, true);
    this.assertEqual(res.id, 7);
    // explicit arguments win over the active record
    res = await this.terminal.execute('read -i 1 -f name', false, true);
    this.assertEqual(res[0].id, 1);
    res = await this.terminal.execute('read -m res.users -i 1 -f login', false, true);
    this.assertEqual(res.model, 'res.users');
    // the id isn't inferred for a model other than the active one
    let failed = false;
    try {
      await this.terminal.execute('read -m res.users -f login', false, true);
    } catch (_err) {
      failed = true;
    }
    this.assertTrue(failed);
  }

  async test_active_record_agent() {
    // Same call as the agent's 'run_command'
    const run = (cmd: string) => this.terminal.executeAll(cmd, false, true, false, false);
    const getRef = async () => (await run('read -m res.partner -i 7 -f ref'))[0].ref;
    await this.terminal.execute('view res.partner 7', false, true);
    await asyncSleep(2500);
    const orig_ref = await getRef();
    const value = `ref_${Date.now()}`;
    this.terminal.setUnsafeCmdGuard(async () => true);
    try {
      for (const cmd of [
        `write -v {ref: '${value}'}`,
        `write -m res.partner -v {ref: '${value}'}`,
        `write -i 7 -v {ref: '${value}'}`,
        `create -v {name: '${value}'}`,
        'call -c search_count -a [[]]',
        'unlink -i 999999999',
      ]) {
        let error = '';
        try {
          await run(cmd);
        } catch (err) {
          error = describeCommandError(err);
        }
        this.assertTrue(error.includes('--model'), cmd);
      }
      this.assertEqual(await getRef(), orig_ref);
      // Read-only commands keep the defaults
      this.assertEqual((await run('read -f name'))[0].id, 7);
      await run(`write -m res.partner -i 7 -v {ref: '${value}'}`);
      this.assertEqual(await getRef(), value);
    } finally {
      this.terminal.clearUnsafeCmdGuard();
    }
    // Without the agent, the active record is used
    await run(`write -v {ref: '${String(orig_ref || '')}'}`);
    this.assertEqual((await getRef()) || '', orig_ref || '');
  }

  async test_active_record_pager() {
    const click = (selector: string) => {
      const elm = document.querySelector(selector);
      if (elm instanceof HTMLElement) {
        elm.click();
      }
    };
    const getRID = (): Promise<number> => this.terminal.execute('info --active-id', false, true);
    await doAction({
      type: 'ir.actions.act_window',
      res_model: 'res.partner',
      views: [[false, 'list'], [false, 'form']],
      target: 'current',
    });
    await asyncSleep(2500);
    click('.o_data_row .o_data_cell');
    await asyncSleep(2500);
    const first_id = await getRID();
    this.assertTrue(first_id > 0);
    click('.o_pager_next');
    await asyncSleep(2500);
    const next_id = await getRID();
    this.assertTrue(next_id > 0);
    this.assertNotEqual(next_id, first_id);
    // an empty model is not an omitted model
    let failed = false;
    try {
      await this.terminal.execute("count -m ''", false, true);
    } catch (_err) {
      failed = true;
    }
    this.assertTrue(failed);
  }

  async test_active_record_prompt() {
    const getLabel = (): string =>
      document.querySelector('.o_terminal #terminal-prompt-info-record')?.textContent ?? '';
    await this.terminal.execute('view res.partner 7', false, true);
    await asyncSleep(2500);
    // 'view' hides the terminal
    await this.terminal.doShow();
    this.assertEqual(getLabel(), 'res.partner #7');
    await this.terminal.execute('view res.partner 1', false, true);
    await asyncSleep(2500);
    // 'view' hides the terminal
    await this.terminal.doShow();
    this.assertEqual(getLabel(), 'res.partner #1');
  }

  async test_notify() {
    await this.terminal.execute('notify -m "This is a test!" -t "The Test"', false, true);
    this.assertTrue(this.isNotifyShowed());
  }

  async test_sysparam() {
    // Test set operation
    const testKey = `test_key_${uniqueId()}`;
    const testValue = `test_value_${uniqueId()}`;

    // Test list operation first to verify basic functionality
    let res = await this.terminal.execute('sysparam -o list', false, true);
    this.assertTrue(Array.isArray(res), 'List operation should return an array');
    this.assertTrue(res.length > 0, 'List operation should return at least one parameter');

    // Test get operation with non-existent key
    res = await this.terminal.execute('sysparam -o get -k non_existent_key', false, true);
    this.assertTrue(res === false, 'Get operation should return false for non-existent key');

    // Test set operation with missing parameters
    res = await this.terminal.execute('sysparam -o set', false, true);
    this.assertTrue(res === false, 'Set operation should return false when missing key');
    res = await this.terminal.execute('sysparam -o set -k test_key', false, true);
    this.assertTrue(res === false, 'Set operation should return false when missing value');

    res = await this.terminal.execute(`sysparam -o set -k ${testKey} -v ${testValue}`, false, true);
    this.assertTrue(res, 'Set operation should return true for new parameter or updated parameter');

    // Test get operation with the set key
    res = await this.terminal.execute(`sysparam -o get -k ${testKey}`, false, true);
    this.assertEqual(res, testValue, 'Get operation should return the correct value');

    // Test default get operation (without specifying -o get)
    res = await this.terminal.execute(`sysparam -k ${testKey}`, false, true);
    this.assertEqual(res, testValue, 'Default operation should return the correct value');

    // Test update operation
    const updatedValue = `updated_value_${uniqueId()}`;
    res = await this.terminal.execute(`sysparam -o set -k ${testKey} -v ${updatedValue}`, false, true);
    this.assertTrue(res, 'Update operation should return true');

    // Verify the update
    res = await this.terminal.execute(`sysparam -k ${testKey}`, false, true);
    this.assertEqual(res, updatedValue, 'Get operation should return the updated value');

    // Test list operation again to verify our parameter is in the list
    res = await this.terminal.execute('sysparam -o list', false, true);
    this.assertTrue(Array.isArray(res), 'List operation should return an array');
    this.assertTrue(res.length > 0, 'List operation should return at least one parameter');

    // Find our test parameter in the list
    const foundParam = res.find(param => param.key === testKey);
    this.assertNotEmpty(foundParam, 'Test parameter should be found in the list');
    this.assertEqual(foundParam.value, updatedValue, 'Parameter value in list should match the updated value');

    // Test invalid operation
    res = await this.terminal.execute('sysparam -o invalid_operation', false, true);
    this.assertTrue(res === false, 'Invalid operation should return false');
  }

  async test_sysparam_types() {
    const version = getOdooVersion('major');
    const modern = typeof version === 'number' && version >= 20;
    const key = uniqueId('test_sysparam_types_');
    try {
      for (const [type, value] of [
        ['str', 'text'],
        ['int', 42],
        ['int', 0],
        ['float', 1.5],
        ['float', 0],
        ['bool', true],
        ['bool', false],
        ['str', ''],
      ]) {
        if (!modern && (type === 'bool' || value === '')) continue;
        this.assertTrue(await this.terminal.execute(
          `sysparam -o set -k ${key} --type ${type} -v ${JSON.stringify(value)}`, false, true,
        ));
        this.assertEqual(
          await this.terminal.execute(`sysparam -k ${key} -t ${type}`, false, true),
          modern ? value : String(value),
        );
      }
      this.assertFalse(await this.terminal.execute(`sysparam -o set -k ${key} --type int`, false, true));
      this.assertFalse(await this.terminal.execute(`sysparam -o set -k ${key} --type invalid -v 1`, false, true));
      this.assertFalse(await this.terminal.execute(`sysparam -k ${key} --type invalid`, false, true));
      this.assertFalse(await this.terminal.execute(`sysparam -k ${key}_missing --type bool`, false, true));
    } finally {
      await this.terminal.execute(
        `unlink -m ir.config_parameter -i (call -m ir.config_parameter -c search -a [[[key, =, ${key}]]])`, false, true,
      );
    }
  }

  async test_read_group() {
    const version = getOdooVersion('major');
    // Explicit aggregate functions and aliases were introduced after Odoo 11.
    const supportsAggregates = typeof version === 'number' && version >= 12;
    const res = await this.terminal.execute('read_group -m res.partner -g country_id', false, true);
    this.assertTrue(Array.isArray(res));
    this.assertTrue(res.length > 0);
    const grouped = await this.terminal.execute(
      `read_group -m res.partner -g is_company -f ${supportsAggregates ? '["total:sum(id)",color]' : '[color]'} -d [[id, in, [1,2,3]]]`,
      false,
      true,
    );
    if (supportsAggregates) {
      this.assertEqual(grouped.reduce((sum, row) => sum + row.total, 0), 6, JSON.stringify(grouped));
    }
    this.assertTrue(grouped.every(row => typeof row.color === 'number'));
    this.assertEmpty(await this.terminal.execute('read_group -m res.partner -g country_id -d [[id, =, 0]]', false, true));
    if (typeof version === 'number' && version >= 20) {
      const raw = await this.terminal.execute(
        'rpc -o {model: "res.partner", method: "read_group", args: [[[id, in, [1,2,3]]], [], ["__count"]], kwargs: {context: {active_test: false}}}',
        false,
        true,
      );
      this.assertEqual(raw[0][0], 3);
    }
  }

  async test_describe() {
    const res = await this.terminal.execute('describe -m res.partner', false, true);
    this.assertTrue(res.count > 0);
    this.assertNotEmpty(res.key_fields);
  }

  async test_daterange() {
    const res = await this.terminal.execute('daterange -m res.partner -f create_date', false, true);
    this.assertEqual(res.model, 'res.partner');
    this.assertEqual(res.field, 'create_date');
    this.assertNotEmpty(res.min);
    this.assertNotEmpty(res.max);
  }

  async test_renew_database() {
    // Test with default parameters
    let res = await this.terminal.execute('renew_database', false, true);
    this.assertTrue(res.some(param => param.param === 'database.create_date'), "database.create_date should be in the list");
    this.assertTrue(res.some(param => param.param === 'database.expiration_date'), "database.expiration_date should be in the list");

    // Test with dbuuid flag
    res = await this.terminal.execute('renew_database -r', false, true);
    this.assertTrue(res.some(param => param.param === 'database.uuid'), "database.uuid should be in the list");

    // Test with expires_in parameter
    res = await this.terminal.execute('renew_database -e 60', false, true);
    const expirationParam = res.find(param => param.param === 'database.expiration_date');
    this.assertTrue(expirationParam && new Date(expirationParam.value) > new Date(), `expiration_date should be in the future ${expirationParam.value}`);

    // Test with both dbuuid and expires_in parameters
    res = await this.terminal.execute('renew_database -r -e 90', false, true);
    this.assertTrue(res.some(param => param.param === 'database.uuid'), "database.uuid should be in the list");
    const expirationParamWithUuid = res.find(param => param.param === 'database.expiration_date');
    const expectedExpirationDate = new Date();
    expectedExpirationDate.setDate(new Date().getDate() + 90)
    expectedExpirationDate.setHours(0)
    const expectedExpirationDateFormated = expectedExpirationDate.toISOString().slice(0, 10)
    const actualExpirationDate = new Date(expirationParamWithUuid.value).toISOString().slice(0, 10);
    this.assertTrue(
      actualExpirationDate === expectedExpirationDateFormated,
      `expiration_date should be as expected ${expectedExpirationDateFormated} != ${actualExpirationDate}`
    );

    // Test with past expires_in value
    res = await this.terminal.execute('renew_database -e -10', false, true);
    const pastExpirationParam = res.find(param => param.param === 'database.expiration_date');
    this.assertTrue(pastExpirationParam && new Date(pastExpirationParam.value) < new Date(), "expiration_date should be in the past");
  }
}
