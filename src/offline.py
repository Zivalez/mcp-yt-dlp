"""Deny new sockets in local media processors and all their descendants."""

import ctypes as c
import errno
import os
import sys


def restrict_network():
    lib = c.CDLL("libseccomp.so.2")
    lib.seccomp_init.argtypes = [c.c_uint32]
    lib.seccomp_init.restype = c.c_void_p
    lib.seccomp_syscall_resolve_name.argtypes = [c.c_char_p]
    lib.seccomp_rule_add.argtypes = [c.c_void_p, c.c_uint32, c.c_int, c.c_uint]
    lib.seccomp_load.argtypes = [c.c_void_p]
    lib.seccomp_release.argtypes = [c.c_void_p]
    lib.seccomp_release.restype = None
    allow = 0x7FFF0000  # SCMP_ACT_ALLOW
    deny = 0x00050000 | errno.EPERM  # SCMP_ACT_ERRNO
    ctx = lib.seccomp_init(allow)
    if not ctx:
        raise RuntimeError("Cannot initialize media isolation")
    try:
        for name in (b"socket", b"connect", b"bind", b"listen", b"io_uring_setup"):
            number = lib.seccomp_syscall_resolve_name(name)
            if number == -1 or lib.seccomp_rule_add(ctx, deny, number, 0):
                raise RuntimeError("Cannot install media policy")
        if lib.seccomp_load(ctx):
            raise RuntimeError("Cannot enforce media policy")
    finally:
        lib.seccomp_release(ctx)


if __name__ == "__main__":
    restrict_network()
    os.execvp(sys.argv[1], sys.argv[1:])
