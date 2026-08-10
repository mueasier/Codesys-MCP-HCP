import json
import sys
import scriptengine as script_engine


COMPILE_CATEGORY_SPECS = (
    ('Build', '97F48D64-A2A3-4856-B640-75C046E37EA9'),
    ('Additional code checks', '220493A1-F49B-4416-9A3F-A545DB707CBE'),
    ('Precompile', '217BC73E-759B-4A3C-BFA1-991C938A6541'),
)

COMPILE_MESSAGES_START = "### COMPILE_MESSAGES_START ###"
COMPILE_MESSAGES_END = "### COMPILE_MESSAGES_END ###"


def _compile_guid_key(value):
    return str(value).strip('{}').lower()


def _compile_category_name(guid, fallback):
    try:
        return script_engine.system.get_message_category_description(guid)
    except Exception:
        return fallback


def discover_compile_message_categories():
    """Merge HCP's partial dynamic list with the known compile categories."""
    categories = []
    seen = set()

    try:
        dynamic = script_engine.system.get_message_categories()
        if dynamic is not None:
            for category in dynamic:
                guid = None
                name = None
                try:
                    if hasattr(category, 'guid'):
                        guid = category.guid
                        name = (getattr(category, 'description', None)
                                or getattr(category, 'name', None))
                    elif isinstance(category, (tuple, list)) and len(category) > 0:
                        guid = category[0]
                        if len(category) > 1:
                            name = category[1]
                    else:
                        guid = category
                except Exception:
                    continue
                if guid is None:
                    continue
                key = _compile_guid_key(guid)
                if key in seen:
                    continue
                if name is None:
                    name = _compile_category_name(guid, key)
                categories.append((guid, name, 'dynamic'))
                seen.add(key)
    except Exception as error:
        print("WARN: get_message_categories() failed: %s" % error)

    # HCP Addon 4.2 returns a non-empty but incomplete dynamic list. Always
    # merge the known categories instead of treating them as an empty-only
    # fallback.
    for fallback_name, guid_text in COMPILE_CATEGORY_SPECS:
        try:
            guid = script_engine.Guid('{%s}' % guid_text)
            key = _compile_guid_key(guid)
            if key in seen:
                continue
            name = _compile_category_name(guid, fallback_name)
            categories.append((guid, name, 'known'))
            seen.add(key)
        except Exception as error:
            print("WARN: compile category %s unavailable: %s" % (
                fallback_name, error))

    return categories


def clear_compile_message_categories(categories):
    for guid, name, source in categories:
        try:
            script_engine.system.clear_messages(guid)
        except Exception as error:
            print("WARN: clear_messages('%s') failed: %s" % (name, error))


def _compile_severity_labels():
    labels = {}
    try:
        severity = script_engine.Severity
        labels = {
            severity.FatalError: 'fatal',
            severity.Error: 'error',
            severity.Warning: 'warning',
            severity.Information: 'info',
            severity.Text: 'text',
        }
    except Exception as error:
        print("WARN: Could not map compiler severities: %s" % error)
    return labels


def _compile_severity_text(value, labels):
    try:
        return labels.get(value, str(value).split('.')[-1].lower())
    except Exception:
        return 'unknown'


def _compile_message_entry(message, category_name, severity_text):
    entry = {
        'category': _to_unicode(category_name),
        'severity': severity_text,
        'text': _to_unicode(getattr(
            message, 'text', getattr(message, 'message', str(message)))),
    }
    if hasattr(message, 'prefix') and hasattr(message, 'number'):
        try:
            entry['code'] = _to_unicode("%s%s" % (
                message.prefix, message.number))
        except Exception:
            pass
    if hasattr(message, 'object_name'):
        entry['object'] = _to_unicode(message.object_name)
    elif hasattr(message, 'source'):
        entry['object'] = _to_unicode(message.source)
    if hasattr(message, 'line_number'):
        entry['line'] = message.line_number
    elif hasattr(message, 'position'):
        entry['line'] = message.position
    return entry


def collect_compile_message_payload(categories=None):
    if categories is None:
        categories = discover_compile_message_categories()

    labels = _compile_severity_labels()
    keep = ('fatal', 'error', 'warning')
    messages = []
    seen = set()
    category_results = []
    raw_message_count = 0

    for guid, name, source in categories:
        stats = {
            'guid': _compile_guid_key(guid),
            'name': _to_unicode(name),
            'source': source,
            'raw_count': 0,
            'severity_counts': {},
        }
        try:
            category_messages = script_engine.system.get_message_objects(guid)
            if category_messages is None:
                category_messages = []
            for message in category_messages:
                raw_message_count += 1
                stats['raw_count'] += 1
                severity_text = _compile_severity_text(
                    getattr(message, 'severity', None), labels)
                counts = stats['severity_counts']
                counts[severity_text] = counts.get(severity_text, 0) + 1
                if severity_text not in keep:
                    continue
                entry = _compile_message_entry(message, name, severity_text)
                key = (
                    entry.get('severity'),
                    entry.get('text'),
                    entry.get('object'),
                    entry.get('line'),
                    entry.get('code'),
                )
                if key in seen:
                    continue
                seen.add(key)
                messages.append(entry)
        except Exception as error:
            stats['error'] = _to_unicode(error)
            print("WARN: get_message_objects('%s') failed: %s" % (name, error))
        category_results.append(stats)
        print("DEBUG: compile category '%s': raw=%d severities=%s" % (
            name, stats['raw_count'], stats['severity_counts']))

    return {
        'messages': messages,
        'raw_message_count': raw_message_count,
        'categories': category_results,
    }


def emit_compile_message_payload(payload):
    payload_json = json.dumps(
        payload, ensure_ascii=False, default=_json_default)
    if isinstance(payload_json, unicode):
        payload_json = payload_json.encode('utf-8')
    sys.stdout.write(COMPILE_MESSAGES_START + "\n")
    sys.stdout.write(payload_json)
    sys.stdout.write("\n" + COMPILE_MESSAGES_END + "\n")
    sys.stdout.flush()
