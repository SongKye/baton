# Baton web terminal (#164): runs the user's login shell in a real pseudo-terminal using only Python's standard
# library, so Baton needs no native Node module. Node talks to it over pipes:
#   stdin  -> keystrokes for the shell        stdout <- everything the shell prints
#   fd 3   -> "rows cols\n" lines to resize the terminal
# Usage: python3 -I pty-helper.py <cwd> <rows> <cols> <shell>
import errno, fcntl, os, pty, select, signal, struct, sys, termios

cwd, rows, cols, shell = sys.argv[1], int(sys.argv[2]), int(sys.argv[3]), sys.argv[4]

pid, master = pty.fork()
if pid == 0:
    try:
        os.chdir(cwd)
    except OSError:
        pass
    os.execvp(shell, [shell, '-l'])


def resize(r, c):
    fcntl.ioctl(master, termios.TIOCSWINSZ, struct.pack('HHHH', r, c, 0, 0))


def write_all(fd, data):
    while data:
        try:
            n = os.write(fd, data)
        except OSError as e:
            if e.errno == errno.EINTR:
                continue
            raise
        data = data[n:]


def hang_up(*_):
    try:
        os.kill(pid, signal.SIGHUP)
    except OSError:
        pass
    os._exit(0)


signal.signal(signal.SIGTERM, hang_up)
resize(rows, cols)

watch = [master, 0]
try:
    os.fstat(3)
    watch.append(3)
except OSError:
    pass
pending = b''
while True:
    try:
        ready, _, _ = select.select(watch, [], [])
    except InterruptedError:
        continue
    if master in ready:
        try:
            data = os.read(master, 65536)
        except OSError:
            data = b''
        if not data:
            break
        write_all(1, data)
    if 0 in ready:
        data = os.read(0, 65536)
        if not data:
            hang_up()
        write_all(master, data)
    if 3 in ready:
        data = os.read(3, 256)
        if not data:
            watch.remove(3)
        pending += data
        while b'\n' in pending:
            line, pending = pending.split(b'\n', 1)
            try:
                r, c = (int(x) for x in line.split())
                resize(max(2, min(r, 500)), max(10, min(c, 1000)))
                os.kill(pid, signal.SIGWINCH)
            except (ValueError, OSError):
                pass

_, status = os.waitpid(pid, 0)
sys.exit(os.waitstatus_to_exitcode(status) if hasattr(os, 'waitstatus_to_exitcode') else 0)
