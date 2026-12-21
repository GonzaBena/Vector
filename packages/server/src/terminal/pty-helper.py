import fcntl
import json
import os
import select
import signal
import struct
import sys
import termios
import pty


def write_all(fd: int, data: bytes) -> None:
    view = memoryview(data)
    written = 0
    total = len(view)
    while written < total:
        n = os.write(fd, view[written:])
        if n <= 0:
            raise OSError("short write")
        written += n


def set_winsize(fd: int, rows: int, cols: int) -> None:
    rows = max(1, min(rows, 500))
    cols = max(2, min(cols, 500))
    fcntl.ioctl(fd, termios.TIOCSWINSZ, struct.pack("HHHH", rows, cols, 0, 0))


def terminate_group(pid: int) -> None:
    try:
        pgid = os.getpgid(pid)
    except OSError:
        return
    for sig in (signal.SIGHUP, signal.SIGTERM):
        try:
            os.killpg(pgid, sig)
        except OSError:
            pass


def main() -> int:
    if len(sys.argv) < 4:
        sys.stderr.write("usage: pty-helper.py <argv-json> <cols> <rows>\n")
        return 2

    cmd = json.loads(sys.argv[1])
    if not isinstance(cmd, list) or not cmd or not all(isinstance(x, str) for x in cmd):
        sys.stderr.write("invalid argv\n")
        return 2

    cols = int(sys.argv[2])
    rows = int(sys.argv[3])

    master, slave = pty.openpty()
    set_winsize(slave, rows, cols)

    pid = os.fork()
    if pid == 0:
        try:
            os.setsid()
            fcntl.ioctl(slave, termios.TIOCSCTTY, 0)
            os.dup2(slave, 0)
            os.dup2(slave, 1)
            os.dup2(slave, 2)
            os.close(master)
            os.close(slave)
            os.closerange(3, 1024)
            os.execvpe(cmd[0], cmd, os.environ)
        except OSError as exc:
            msg = f"\r\n[Vector Terminal] No se pudo ejecutar '{cmd[0]}': {exc.strerror or exc}\r\n"
            try:
                os.write(2, msg.encode("utf-8", errors="replace"))
            except OSError:
                pass
            os._exit(127)

    os.close(slave)

    stopping = False

    def on_signal(_signum, _frame):
        nonlocal stopping
        stopping = True
        terminate_group(pid)

    signal.signal(signal.SIGTERM, on_signal)
    signal.signal(signal.SIGINT, on_signal)
    signal.signal(signal.SIGHUP, on_signal)

    stdin_open = True
    ctrl_fd = 3
    ctrl_open = True
    ctrl_buf = b""

    try:
        while not stopping:
            read_fds = [master]
            if stdin_open:
                read_fds.append(0)
            if ctrl_open:
                read_fds.append(ctrl_fd)
            try:
                ready, _, _ = select.select(read_fds, [], [], 0.25)
            except InterruptedError:
                continue

            if master in ready:
                try:
                    data = os.read(master, 8192)
                except OSError:
                    break
                if not data:
                    break
                try:
                    write_all(1, data)
                except OSError:
                    terminate_group(pid)
                    break

            if stdin_open and 0 in ready:
                try:
                    data = os.read(0, 8192)
                except OSError:
                    stdin_open = False
                    data = b""
                if not data:
                    stdin_open = False
                else:
                    try:
                        write_all(master, data)
                    except OSError:
                        break

            if ctrl_open and ctrl_fd in ready:
                try:
                    chunk = os.read(ctrl_fd, 4096)
                except OSError:
                    chunk = b""
                if not chunk:
                    # Parent closed control pipe: shut down child cleanly.
                    ctrl_open = False
                    terminate_group(pid)
                    break
                ctrl_buf += chunk
                while b"\n" in ctrl_buf:
                    line, ctrl_buf = ctrl_buf.split(b"\n", 1)
                    if not line.strip():
                        continue
                    try:
                        msg = json.loads(line.decode("utf-8"))
                    except Exception:
                        continue
                    kind = msg.get("type")
                    if kind == "resize":
                        try:
                            set_winsize(master, int(msg["rows"]), int(msg["cols"]))
                            os.killpg(os.getpgid(pid), signal.SIGWINCH)
                        except OSError:
                            pass
                    elif kind == "kill":
                        stopping = True
                        terminate_group(pid)
                        break

            # Non-blocking reap check in case child exited without closing slave yet.
            try:
                done_pid, status = os.waitpid(pid, os.WNOHANG)
                if done_pid == pid:
                    # Drain any remaining buffered output from master.
                    while True:
                        r, _, _ = select.select([master], [], [], 0.02)
                        if not r:
                            break
                        try:
                            rem = os.read(master, 8192)
                        except OSError:
                            break
                        if not rem:
                            break
                        try:
                            write_all(1, rem)
                        except OSError:
                            break
                    code = os.waitstatus_to_exitcode(status)
                    return code if code >= 0 else 128 - code
            except ChildProcessError:
                return 0
    finally:
        try:
            os.close(master)
        except OSError:
            pass

    try:
        _, status = os.waitpid(pid, 0)
        code = os.waitstatus_to_exitcode(status)
        return code if code >= 0 else 128 - code
    except ChildProcessError:
        return 0


if __name__ == "__main__":
    sys.exit(main())
