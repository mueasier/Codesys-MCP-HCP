import sys, scriptengine as script_engine, os, traceback, tempfile

try:
    import StringIO
except ImportError:
    StringIO = None


_COMPILE_DEBUG_PATH = os.path.join(
    tempfile.gettempdir(), 'codesys-mcp-compile-debug.txt')
_ORIG_STDOUT = sys.stdout
_DEBUG_BUFFER = StringIO.StringIO() if StringIO is not None else None


class _Tee(object):
    def __init__(self, *sinks):
        self._sinks = sinks

    def write(self, data):
        for sink in self._sinks:
            try:
                sink.write(data)
            except Exception:
                pass

    def flush(self):
        for sink in self._sinks:
            try:
                if hasattr(sink, 'flush'):
                    sink.flush()
            except Exception:
                pass


if _DEBUG_BUFFER is not None:
    sys.stdout = _Tee(_ORIG_STDOUT, _DEBUG_BUFFER)


def _flush_compile_debug():
    if _DEBUG_BUFFER is None:
        return
    try:
        content = _DEBUG_BUFFER.getvalue()
        if isinstance(content, unicode):
            content = content.encode('utf-8')
        with open(_COMPILE_DEBUG_PATH, 'wb') as debug_file:
            debug_file.write(content)
    except Exception:
        pass


try:
    print("DEBUG: compile_project script: Project='%s'" % PROJECT_FILE_PATH)
    primary_project = ensure_project_open(PROJECT_FILE_PATH)
    project_name = os.path.basename(PROJECT_FILE_PATH)

    target_app = None
    app_name = "N/A"
    project_kind = "unknown"

    try:
        target_app = primary_project.active_application
        if target_app:
            app_name = getattr(
                target_app, 'get_name', lambda: "Unnamed App (Active)")()
            project_kind = "application"
            print("DEBUG: Found active application: %s" % app_name)
    except Exception as error:
        print("WARN: Could not get active application: %s" % error)

    if not target_app:
        try:
            for child in primary_project.get_children(True):
                if (hasattr(child, 'is_application')
                        and child.is_application
                        and (hasattr(child, 'build')
                             or hasattr(child, 'generate_code'))):
                    target_app = child
                    app_name = getattr(
                        child, 'get_name', lambda: "Unnamed App")()
                    project_kind = "application"
                    print("DEBUG: Found application: %s" % app_name)
                    break
        except Exception as error:
            print("WARN: Error finding application object: %s" % error)

    if not target_app:
        is_library_extension = PROJECT_FILE_PATH.lower().endswith('.library')
        has_library_marker = (
            (hasattr(primary_project, 'is_library')
             and getattr(primary_project, 'is_library', False))
            or (hasattr(primary_project, 'IsLibrary')
                and getattr(primary_project, 'IsLibrary', False))
        )
        if is_library_extension or has_library_marker:
            project_kind = "library"
            app_name = "(library pool)"
            print("DEBUG: Library project detected.")
        else:
            raise RuntimeError(
                "No compilable target found in project '%s'." % project_name)

    try:
        if hasattr(primary_project, 'dirty') and primary_project.dirty:
            primary_project.save()
            print("DEBUG: Saved dirty project before build.")
    except Exception as error:
        print("WARN: Pre-build save failed (continuing): %s" % error)

    categories = discover_compile_message_categories()
    print("DEBUG: %d merged message categories will be cleared." % (
        len(categories)))
    for guid, name, source in categories:
        print("DEBUG: category '%s' guid=%s source=%s" % (
            name, guid, source))
    clear_compile_message_categories(categories)

    build_invoked = False

    if project_kind == "application":
        if hasattr(target_app, 'clean'):
            try:
                target_app.clean()
                print("DEBUG: target_app.clean() executed for '%s'." % app_name)
            except Exception as error:
                print("WARN: target_app.clean() raised: %s" % error)
        if hasattr(target_app, 'clean_all'):
            try:
                target_app.clean_all()
                print("DEBUG: target_app.clean_all() executed for '%s'." % app_name)
            except Exception as error:
                print("WARN: target_app.clean_all() raised: %s" % error)

        if hasattr(target_app, 'build'):
            try:
                target_app.build()
                build_invoked = True
                print("DEBUG: build() executed for application '%s'." % app_name)
            except Exception as error:
                print("WARN: build() raised: %s" % error)
        if hasattr(target_app, 'generate_code'):
            try:
                target_app.generate_code()
                build_invoked = True
                print("DEBUG: generate_code() executed for application '%s'." % (
                    app_name))
            except Exception as error:
                print("WARN: generate_code() raised: %s" % error)

    elif project_kind == "library":
        method_names = (
            'check_all_pool_objects',
            'checkall_pool_objects',
            'check_pool_objects',
            'compile_pool_objects',
            'build_all',
            'check_all',
        )
        for method_name in method_names:
            if not hasattr(primary_project, method_name):
                continue
            try:
                getattr(primary_project, method_name)()
                build_invoked = True
                print("DEBUG: primary_project.%s() executed." % method_name)
                break
            except Exception as error:
                print("WARN: primary_project.%s() raised: %s" % (
                    method_name, error))

        if not build_invoked:
            try:
                checked = 0
                for child in primary_project.get_children(True):
                    if getattr(child, 'is_folder', False):
                        continue
                    for verb in ('check', 'compile', 'build'):
                        if not hasattr(child, verb):
                            continue
                        try:
                            getattr(child, verb)()
                            checked += 1
                            build_invoked = True
                        except Exception:
                            pass
                        break
                print("DEBUG: checked %d library pool objects." % checked)
            except Exception as error:
                print("WARN: pool-object iteration failed: %s" % error)

    if not build_invoked:
        raise TypeError(
            "Target '%s' (kind=%s) supports no known compile entry point." % (
                app_name, project_kind))

    print("Compile Triggered For Application: %s" % app_name)
    print("In Project: %s" % project_name)
    print("SCRIPT_SUCCESS: Compilation triggered; collect messages next.")
    print("DEBUG: post-mortem debug trace at %s" % _COMPILE_DEBUG_PATH)
    _flush_compile_debug()
    sys.stdout = _ORIG_STDOUT
    sys.exit(0)
except Exception as error:
    detailed_error = traceback.format_exc()
    error_message = "Error compiling project %s: %s\n%s" % (
        PROJECT_FILE_PATH, error, detailed_error)
    print(error_message)
    print("SCRIPT_ERROR: %s" % error_message)
    _flush_compile_debug()
    sys.stdout = _ORIG_STDOUT
    sys.exit(1)
