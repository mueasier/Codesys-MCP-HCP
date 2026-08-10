import sys, os, scriptengine as script_engine, traceback


try:
    primary_project = script_engine.projects.primary

    payload = {
        'is_open': primary_project is not None,
        'name': None,
        'path': None,
        'dirty': None,
    }

    if primary_project is not None:
        try:
            project_path = _to_unicode(primary_project.path)
        except Exception:
            project_path = u""

        try:
            project_name = _to_unicode(primary_project.get_name())
        except Exception:
            project_name = u""
        if not project_name and project_path:
            project_name = _to_unicode(os.path.basename(project_path))

        try:
            dirty = bool(primary_project.dirty)
        except Exception:
            dirty = None

        payload['name'] = project_name or None
        payload['path'] = project_path or None
        payload['dirty'] = dirty

    emit_result(payload)
    print("SCRIPT_SUCCESS: Current project queried.")
    sys.exit(0)
except Exception as error:
    detailed_error = traceback.format_exc()
    print("Error querying current project: %s\n%s" % (
        error, detailed_error))
    print("SCRIPT_ERROR: %s" % error)
    sys.exit(1)
