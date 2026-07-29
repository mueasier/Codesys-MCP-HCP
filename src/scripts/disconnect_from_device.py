import sys, scriptengine as script_engine, os, traceback


try:
    print("DEBUG: disconnect_from_device: Project='%s'" % PROJECT_FILE_PATH)
    primary_project = ensure_project_open(PROJECT_FILE_PATH)

    target_app = primary_project.active_application
    if not target_app:
        for child in primary_project.get_children(True):
            if hasattr(child, 'is_application') and child.is_application:
                target_app = child
                break
    if not target_app:
        raise RuntimeError("No application found in project.")

    app_name = getattr(target_app, 'get_name', lambda: "Unknown")()

    # Creating an online wrapper can itself require an executor frame. A
    # localized Stack-empty error must not be mistaken for "already out".
    online_app = None
    try:
        online_app = script_engine.online.create_online_application(target_app)
    except Exception as create_err:
        if _is_stack_empty_error(create_err):
            executor = _get_online_executor()
            if executor is None:
                raise RuntimeError(
                    "Could not inspect connection state: executor fallback unavailable."
                )
            online_app = with_executor(
                script_engine.online.create_online_application,
                target_app,
            )
        else:
            print("DEBUG: create_online_application raised: %s" % create_err)

    if online_app is None:
        print("Not connected to device for application: %s (no-op)." % app_name)
        print("SCRIPT_SUCCESS: Already disconnected.")
        sys.exit(0)

    if hasattr(online_app, 'is_logged_in'):
        logged_in = with_executor(lambda: online_app.is_logged_in)
        if not logged_in:
            print("Not connected to device for application: %s (no-op)." % app_name)
            print("SCRIPT_SUCCESS: Already disconnected.")
            sys.exit(0)

    if not hasattr(online_app, 'logout'):
        raise TypeError("Online application does not support logout().")

    with_executor(online_app.logout)
    if hasattr(online_app, 'is_logged_in'):
        logged_in_after = with_executor(lambda: online_app.is_logged_in)
        if logged_in_after:
            raise RuntimeError("logout() returned but the application is still logged in.")
    print("DEBUG: Logout successful and verified.")

    print("Disconnected from device for application: %s" % app_name)
    print("SCRIPT_SUCCESS: Disconnected from device successfully.")
    sys.exit(0)
except Exception as e:
    detailed_error = traceback.format_exc()
    error_message = "Error disconnecting from device for project %s: %s\n%s" % (
        PROJECT_FILE_PATH, e, detailed_error)
    print(error_message)
    print("SCRIPT_ERROR: %s" % error_message)
    sys.exit(1)
