import { describe, it, expect } from 'vitest';
import * as fs from 'fs';
import * as path from 'path';
import { ScriptManager } from '../../src/script-manager';

/**
 * Integration tests that verify the full script preparation pipeline.
 * These don't require CODESYS but verify the template system works end-to-end.
 */
describe('E2E Script Preparation', () => {
  const scriptsDir = path.join(__dirname, '..', '..', 'src', 'scripts');
  const mgr = new ScriptManager(scriptsDir);

  it('open_project script prepares correctly with helpers', () => {
    const script = mgr.prepareScriptWithHelpers(
      'open_project',
      { PROJECT_FILE_PATH: 'C:\\Projects\\Test.project' },
      ['ensure_project_open']
    );
    // Should contain ensure_project_open function
    expect(script).toContain('def ensure_project_open');
    // Should contain the actual open logic
    expect(script).toContain('Project Opened');
    // ScriptManager.interpolate Python-escapes backslashes so the path's
    // single \'s appear as \\ in the source (Python decodes back to single).
    expect(script).toContain('C:\\\\Projects\\\\Test.project');
    // Should contain success marker
    expect(script).toContain('SCRIPT_SUCCESS');
  });

  it('open_project script uses LF-only source for IronPython exec', () => {
    const script = mgr.prepareScriptWithHelpers(
      'open_project',
      { PROJECT_FILE_PATH: 'C:\\Projects\\Test.project' },
      ['_text_utils', 'ensure_project_open']
    );
    expect(script).not.toContain('\r');
  });

  it('keeps every IronPython template ASCII-only without coding headers', () => {
    const violations = fs.readdirSync(scriptsDir)
      .filter((name) => name.endsWith('.py'))
      .filter((name) => {
        const content = fs.readFileSync(path.join(scriptsDir, name));
        const firstTwoLines = content.toString('ascii').split(/\r?\n/, 2).join('\n');
        return content.some((byte) => byte > 0x7F)
          || /coding[:=]\s*utf-8/.test(firstTwoLines);
      });

    expect(violations).toEqual([]);
  });

  it('recognizes English and escaped Chinese stack-empty errors', () => {
    const helper = mgr.loadTemplate('ensure_online_connection');

    expect(helper).toContain("'stack empty' in message");
    expect(helper).toContain("u'\\u5806\\u6808\\u4e3a\\u7a7a' in message");
  });

  it('disconnect uses executor fallback and verifies logout', () => {
    const script = mgr.prepareScriptWithHelpers(
      'disconnect_from_device',
      { PROJECT_FILE_PATH: 'C:\\test.project' },
      ['ensure_project_open', 'ensure_online_connection']
    );

    expect(script).toContain('def _is_stack_empty_error');
    expect(script).toContain('with_executor(online_app.logout)');
    expect(script).toContain('logged_in_after');
  });

  it('create_pou script prepares with both helpers', () => {
    const script = mgr.prepareScriptWithHelpers(
      'create_pou',
      {
        PROJECT_FILE_PATH: 'C:\\test.project',
        POU_NAME: 'MyProgram',
        POU_TYPE_STR: 'Program',
        IMPL_LANGUAGE_STR: 'ST',
        PARENT_PATH: 'Application',
      },
      ['ensure_project_open', 'find_object_by_path']
    );
    expect(script).toContain('def ensure_project_open');
    expect(script).toContain('def find_object_by_path_robust');
    expect(script).toContain('MyProgram');
    expect(script).toContain('POU_TYPE_STR = "Program"');
  });

  it('set_pou_code emits ASCII source for Unicode code content', () => {
    const declCode = 'VAR\n  x : INT;\nEND_VAR';
    const implCode = 'x := 42; // \u4e2d\u6587';

    const script = mgr.prepareScriptWithHelpers(
      'set_pou_code',
      {
        PROJECT_FILE_PATH: 'C:\\test.project',
        POU_FULL_PATH: 'Application/MyPOU',
        DECLARATION_CONTENT: declCode,
        IMPLEMENTATION_CONTENT: implCode,
      },
      ['_text_utils', 'ensure_project_open', 'find_object_by_path']
    );
    expect(script).toContain('Application/MyPOU');
    expect(script).toContain('x := 42; // \\u4e2d\\u6587');
    expect(script).toContain('VAR\\n  x : INT;\\nEND_VAR');
    expect([...script].every((char) => char.charCodeAt(0) <= 0x7F)).toBe(true);
  });

  it('check_status script has no placeholders after load', () => {
    const script = mgr.loadTemplate('check_status');
    // check_status has no {PLACEHOLDER} params
    expect(script).not.toMatch(/\{[A-Z_]+\}/);
    expect(script).toContain('SCRIPT_SUCCESS');
  });

  it('get_current_project emits structured primary-project identity', () => {
    const script = mgr.prepareScriptWithHelpers(
      'get_current_project',
      {},
      ['_text_utils']
    );
    expect(script).toContain('primary_project = script_engine.projects.primary');
    expect(script).toContain("'is_open': primary_project is not None");
    expect(script).toContain('emit_result(payload)');
    expect(script).not.toMatch(/\{[A-Z_]+\}/);
  });

  it.each(['incremental', 'clean', 'clean_all'] as const)(
    'compile_project prepares the %s mode explicitly',
    (mode) => {
      const script = mgr.prepareScriptWithHelpers(
        'compile_project',
        { PROJECT_FILE_PATH: 'C:\\test.project', COMPILE_MODE: mode },
        ['_text_utils', 'ensure_project_open', '_compile_messages']
      );
      expect(script).toContain('def ensure_project_open');
      expect(script).toContain('def discover_compile_message_categories');
      expect(script).toContain('97F48D64-A2A3-4856-B640-75C046E37EA9');
      expect(script).toContain('clear_compile_message_categories(categories)');
      expect(script).toContain(`COMPILE_MODE = "${mode}"`);
      expect(script).toContain('target_app.build()');
      expect(script).toContain('target_app.clean()');
      expect(script).toContain('primary_project.clean_all()');
      expect(script).not.toContain('target_app.rebuild()');
      expect(script).not.toContain('target_app.clean_all()');
      expect(script).not.toContain('target_app.generate_code()');
      expect(script).not.toMatch(/\{[A-Z_]+\}/);
    }
  );

  it('compile_project defaults to incremental mode in the MCP handler', () => {
    const serverSource = fs.readFileSync(
      path.join(__dirname, '..', '..', 'src', 'server.ts'),
      'utf8'
    );
    expect(serverSource).toContain("const mode = args.mode ?? 'incremental';");
  });

  it('compile_project falls back to incremental during a rolling reconnect', () => {
    const script = mgr.prepareScriptWithHelpers(
      'compile_project',
      { PROJECT_FILE_PATH: 'C:\\test.project' },
      ['_text_utils', 'ensure_project_open', '_compile_messages']
    );
    expect(script).toContain('COMPILE_MODE = "{COMPILE_MODE}"');
    expect(script).toContain('COMPILE_MODE = "incremental"');
  });

  it('get_compile_messages queries merged categories individually', () => {
    const script = mgr.prepareScriptWithHelpers(
      'get_compile_messages',
      { PROJECT_FILE_PATH: 'C:\\test.project' },
      ['_text_utils', 'require_project_open', '_compile_messages']
    );
    expect(script).toContain('def require_project_open');
    expect(script).toContain('collect_compile_message_payload(categories)');
    expect(script).toContain('get_message_objects(guid)');
    expect(script).toContain('emit_compile_message_payload(payload)');
  });

  it('all scripts are loadable', () => {
    const scriptNames = [
      'check_status', 'compile_project', 'create_method', 'create_pou',
      'create_project', 'create_property', 'ensure_project_open',
      'find_object_by_path', 'get_current_project', 'get_pou_code',
      'get_project_structure',
      'open_project', 'save_project', 'set_pou_code', 'watcher',
    ];
    for (const name of scriptNames) {
      expect(() => mgr.loadTemplate(name)).not.toThrow();
      const content = mgr.loadTemplate(name);
      expect(content.length).toBeGreaterThan(0);
    }
  });
});
