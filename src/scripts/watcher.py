"""
Persistent watcher script for HCP Works3 IPC.

Runs inside HCP via --runscript, installs a DispatcherTimer on the UI thread,
then returns immediately. Timer callbacks poll the commands directory and
execute one command at a time on the same UI thread without leaving HCP in
the blocked "executing script" state.

{IPC_BASE_DIR} is interpolated by Node.js before launch.
"""
import sys
import os
import time
import traceback
import json

# --- Configuration ---
IPC_BASE_DIR = "{IPC_BASE_DIR}"
COMMANDS_DIR = os.path.join(IPC_BASE_DIR, "commands")
RESULTS_DIR = os.path.join(IPC_BASE_DIR, "results")
POLL_INTERVAL = 50  # milliseconds
WATCHER_VERSION = "0.5.2"
TIMER_KEY = "CodesysMcpPersistentWatcherTimer"

# --- Error capture file (written before anything else can fail) ---
_ERROR_FILE = os.path.join(IPC_BASE_DIR, "watcher_error.txt")


def _write_error(msg):
    try:
        with open(_ERROR_FILE, "a") as f:
            f.write("[%f] %s\n" % (time.time(), msg))
    except:
        pass


try:
    # --- Ensure directories exist ---
    if not os.path.exists(COMMANDS_DIR):
        os.makedirs(COMMANDS_DIR)
    if not os.path.exists(RESULTS_DIR):
        os.makedirs(RESULTS_DIR)

    # --- Atomic file write helper ---
    # Atomic via .NET System.IO.File.Replace on Windows NTFS (no os.remove +
    # os.rename window where readers see no file at all). Plain rename when
    # the destination doesn't yet exist. Falls back to retry-based remove +
    # rename only if the .NET interop is unavailable for some reason.
    def atomic_write(file_path, content):
        tmp_path = file_path + ".tmp"
        # Accept either bytes or unicode; serialize unicode as utf-8 bytes so
        # control-plane data with non-ASCII survives without a codec mismatch.
        if isinstance(content, unicode):
            content = content.encode('utf-8')
        with open(tmp_path, "wb") as f:
            f.write(content)
            f.flush()
            os.fsync(f.fileno())
        try:
            from System.IO import File as _NetFile
            if os.path.exists(file_path):
                _NetFile.Replace(tmp_path, file_path, None)
            else:
                _NetFile.Move(tmp_path, file_path)
        except Exception:
            # Fallback: retry-based remove + rename. Antivirus / Defender
            # scanning the .tmp file can hold a transient lock that os.remove
            # surfaces as WinError 32 (sharing violation); a short retry
            # usually clears it.
            for attempt in range(5):
                try:
                    if os.path.exists(file_path):
                        os.remove(file_path)
                    os.rename(tmp_path, file_path)
                    return
                except OSError:
                    if attempt == 4:
                        raise
                    time.sleep(0.05 * (attempt + 1))

    _write_error("About to import UI dispatcher")
    import clr
    clr.AddReference("WindowsBase")
    from System import AppDomain, TimeSpan
    from System.Windows.Threading import DispatcherTimer
    _write_error("UI dispatcher imported OK")

    # --- File-based logging ---
    _LOG_FILE = os.path.join(IPC_BASE_DIR, "watcher.log")

    def _log(msg):
        try:
            with open(_LOG_FILE, "a") as f:
                f.write("[%f] %s\n" % (time.time(), msg))
        except:
            pass

    # --- Output Capture ---
    def _capture_text(value):
        text = str(value)
        try:
            # emit_result writes utf-8 bytes for headless compatibility. In
            # persistent mode OutputCapture receives those bytes as one-byte
            # unicode code points, so restore them at the write boundary.
            if any(ord(char) > 0x7f for char in text):
                return text.encode('latin-1').decode('utf-8')
        except (UnicodeEncodeError, UnicodeDecodeError):
            pass
        return text

    class OutputCapture:
        def __init__(self):
            self._buffer = []

        def write(self, s):
            self._buffer.append(_capture_text(s))

        def writelines(self, lines):
            self._buffer.extend([_capture_text(line) for line in lines])

        def flush(self):
            pass

        def getvalue(self):
            return ''.join(self._buffer)

    def _do_exec(code, globs):
        # Top-level helper so IronPython 2.7 doesn't reject this as an
        # "unqualified exec in a nested function". Keep this file ASCII-only.
        exec(code, globs)

    def execute_script(script_code, request_id):
        """Execute one command synchronously in the dispatcher callback."""
        success = False
        output = ""
        error = ""
        old_stdout = sys.stdout
        old_stderr = sys.stderr
        capture = OutputCapture()
        sys.stdout = capture
        sys.stderr = capture
        try:
            exec_globals = {
                '__builtins__': __builtins__,
                'sys': sys,
                'os': os,
                'time': time,
                'traceback': traceback,
                'shutil': __import__('shutil'),
            }
            _do_exec(script_code, exec_globals)
            output = capture.getvalue()
            if "SCRIPT_ERROR" in output:
                error = "Script reported error via SCRIPT_ERROR marker"
            else:
                success = True
        except SystemExit as e:
            output = capture.getvalue()
            exit_code = e.code
            if exit_code is None or exit_code == 0:
                success = True
                if "SCRIPT_ERROR" in output:
                    success = False
                    error = "Script reported error via SCRIPT_ERROR marker"
            elif isinstance(exit_code, int):
                if "SCRIPT_SUCCESS" in output and "SCRIPT_ERROR" not in output:
                    success = True
                else:
                    error = "Script exited with code %s" % exit_code
            elif isinstance(exit_code, str):
                error = exit_code
        except KeyboardInterrupt:
            output = capture.getvalue()
            error = "Aborted by user (Cancel pressed in HCP)"
        except Exception as e:
            output = capture.getvalue()
            error = "%s: %s\n%s" % (
                type(e).__name__, str(e), traceback.format_exc())
        finally:
            sys.stdout = old_stdout
            sys.stderr = old_stderr

        return {
            "requestId": request_id,
            "success": success,
            "output": output,
            "error": error,
            "timestamp": time.time(),
        }

    def _cleanup_command_files(command_path, request_id):
        try:
            if os.path.exists(command_path):
                os.remove(command_path)
            script_path = os.path.join(COMMANDS_DIR, "%s.py" % request_id)
            if os.path.exists(script_path):
                os.remove(script_path)
        except:
            pass

    def _result_json(result):
        # The command output can contain unicode category names and compiler
        # messages. IronPython's default ensure_ascii=True encoder takes a
        # broken byte decode path in HCP, so keep the payload unicode and let
        # atomic_write encode it as utf-8.
        return json.dumps(result, ensure_ascii=False)

    def process_command(command_file):
        """Process one command end-to-end in the dispatcher callback."""
        command_path = os.path.join(COMMANDS_DIR, command_file)
        request_id = command_file.replace(".command.json", "")
        result_path = os.path.join(RESULTS_DIR, "%s.result.json" % request_id)

        _log("Processing command: %s" % request_id)

        try:
            with open(command_path, "r") as f:
                command_data = json.loads(f.read())
            script_path = command_data.get("scriptPath", "")
            if not os.path.exists(script_path):
                raise IOError("Script file not found: %s" % script_path)
            with open(script_path, "rb") as f:
                script_code = f.read().decode('utf-8')
            script_code = script_code.replace('\r\n', '\n').replace('\r', '\n')
        except Exception as read_err:
            _log("Error reading command: %s" % read_err)
            atomic_write(result_path, _result_json({
                "requestId": request_id,
                "success": False,
                "output": "",
                "error": "Read error: %s" % read_err,
                "timestamp": time.time(),
            }))
            _cleanup_command_files(command_path, request_id)
            return

        result = execute_script(script_code, request_id)
        atomic_write(result_path, _result_json(result))
        _log("Result written: success=%s" % result.get("success"))
        _cleanup_command_files(command_path, request_id)

    def _terminate_requested():
        return os.path.exists(os.path.join(IPC_BASE_DIR, "terminate.signal"))

    # Stop a watcher already installed in this HCP AppDomain. This prevents
    # duplicate callbacks if a watcher script is run twice in one process.
    old_timer = AppDomain.CurrentDomain.GetData(TIMER_KEY)
    if old_timer is not None:
        try:
            old_timer.Stop()
        except:
            pass

    timer_state = {"processing": False}
    timer = DispatcherTimer()
    timer.Interval = TimeSpan.FromMilliseconds(POLL_INTERVAL)

    def on_timer_tick(sender, event_args):
        # Commands can pump the UI message loop and cause a nested timer tick.
        if timer_state["processing"]:
            return
        timer_state["processing"] = True
        try:
            if _terminate_requested():
                _log("Terminate signal received; dispatcher timer stopped")
                timer.Stop()
                AppDomain.CurrentDomain.SetData(TIMER_KEY, None)
                return

            command_files = sorted([
                name for name in os.listdir(COMMANDS_DIR)
                if name.endswith(".command.json")
            ])
            if command_files:
                process_command(command_files[0])
        except KeyboardInterrupt:
            _log("KeyboardInterrupt during timer callback; watcher continues")
        except Exception as timer_error:
            _log("Timer error: %s\n%s" % (
                timer_error, traceback.format_exc()))
        finally:
            timer_state["processing"] = False

    timer.Tick += on_timer_tick
    AppDomain.CurrentDomain.SetData(TIMER_KEY, timer)
    timer.Start()

    print("[WATCHER] Starting watcher v%s (UI DispatcherTimer)" % WATCHER_VERSION)
    print("[WATCHER] IPC directory: %s" % IPC_BASE_DIR)
    print("[WATCHER] Python version: %s" % sys.version)

    # Publish readiness only after the timer and callback are fully installed.
    ready_path = os.path.join(IPC_BASE_DIR, "ready.signal")
    info = {
        "version": WATCHER_VERSION,
        "python_version": sys.version,
        "platform": sys.platform,
        "ipc_dir": IPC_BASE_DIR,
        "timestamp": time.time(),
        "pid": os.getpid(),
    }
    atomic_write(ready_path, json.dumps(info, indent=2))
    _log("Dispatcher watcher installed; startup script returning")
    print("[WATCHER] Ready signal written to %s" % ready_path)
    print("[WATCHER] Dispatcher timer installed; script returning")

except KeyboardInterrupt:
    _write_error("KeyboardInterrupt during watcher setup; exiting quietly")
    print("[WATCHER] Cancelled during setup")
except Exception as _fatal:
    _write_error("FATAL: %s\n%s" % (_fatal, traceback.format_exc()))
    print("[WATCHER] FATAL ERROR: %s" % _fatal)
    traceback.print_exc()
