"""Reuse the status interpreter across tmux format jobs on Linux."""
import os
import socket
import sys
import zlib


def address():
    # Separate tmux servers, installations and different user data directories.
    folder = os.path.dirname(os.path.abspath(__file__))
    stamps = [os.stat(os.path.join(folder, name)).st_mtime_ns
              for name in ('status_client.py', 'status.py', 'codex_data.py')]
    scope = (folder, stamps, os.environ.get('TMUX', '').rsplit(',', 1)[0],
             *(os.environ.get(k) for k in ('HOME', 'CODEX_HOME', 'XDG_CACHE_HOME', 'XDG_STATE_HOME', 'PATH')))
    return f'\0kael-status-{os.getuid()}-{zlib.crc32(os.fsencode(repr(scope)))}'


def check_peer(sock):
    import struct
    _, uid, _ = struct.unpack('3i', sock.getsockopt(socket.SOL_SOCKET, socket.SO_PEERCRED, 12))
    if uid != os.getuid():
        raise PermissionError('Unexpected status peer')


def serve(listener):
    from concurrent.futures import ThreadPoolExecutor
    from threading import Lock
    import status
    status._shared = True

    # A slow Git checkout must not stall foreground probes. Serialize bar
    # requests so simultaneous clients share a single Codex/Git sample.
    bar = Lock()

    def answer(conn):
        with conn:
            try:
                check_peer(conn)
                conn.settimeout(1)
                raw = conn.recv(65536)
                if not raw:
                    return
                args = [os.fsdecode(x) for x in raw.split(b'\0')]
                if args[0].startswith('--'):
                    result = status.query(args)
                else:
                    with bar:
                        result = status.query(args)
                conn.sendall(b'=' + os.fsencode(result or ''))
            except (OSError, ValueError, IndexError):
                return

    listener.settimeout(15)
    with ThreadPoolExecutor(max_workers=4) as pool, ThreadPoolExecutor(max_workers=1) as sampler:
        status._sampling_pool = sampler
        while True:
            try:
                conn, _ = listener.accept()
            except socket.timeout:
                return
            pool.submit(answer, conn)


def start(name):
    with socket.socket(socket.AF_UNIX, socket.SOCK_SEQPACKET) as listener:
        try:
            listener.bind(name)
        except OSError:
            return  # Another pane may just have started it.
        listener.listen(64)
        if os.fork():
            return
        try:
            os.setsid()
            os.chdir('/')
            with open(os.devnull, 'r+b') as null:
                for fd in range(3):
                    os.dup2(null.fileno(), fd)
            serve(listener)
        finally:
            os._exit(0)


def request(args):
    name = address()
    with socket.socket(socket.AF_UNIX, socket.SOCK_SEQPACKET) as conn:
        conn.settimeout(3)
        try:
            conn.connect(name)
        except ConnectionRefusedError:
            start(name)
            conn.connect(name)
        check_peer(conn)
        conn.sendall(b'\0'.join(map(os.fsencode, args)))
        response = conn.recv(65536)
        if not response.startswith(b'='):
            raise OSError('Status worker disconnected')
        return os.fsdecode(response[1:])


if __name__ == '__main__':
    try:
        result = request(sys.argv[1:])
    except (OSError, AttributeError):
        import status
        result = status.query(sys.argv[1:])
    if result:
        print(result)
