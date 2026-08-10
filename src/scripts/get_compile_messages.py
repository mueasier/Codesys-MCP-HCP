import sys, os, traceback


try:
    print("DEBUG: get_compile_messages script: Project='%s'" % PROJECT_FILE_PATH)
    require_project_open(PROJECT_FILE_PATH)
    project_name = os.path.basename(PROJECT_FILE_PATH)

    categories = discover_compile_message_categories()
    payload = collect_compile_message_payload(categories)
    emit_compile_message_payload(payload)

    print("Project: %s" % project_name)
    print("Raw Message Count: %d" % payload['raw_message_count'])
    print("Diagnostic Count: %d" % len(payload['messages']))
    print("SCRIPT_SUCCESS: Compile messages retrieved.")
    sys.exit(0)
except Exception as error:
    detailed_error = traceback.format_exc()
    error_message = "Error getting compile messages for project %s: %s\n%s" % (
        PROJECT_FILE_PATH, error, detailed_error)
    print(error_message)
    print("SCRIPT_ERROR: %s" % error_message)
    sys.exit(1)
