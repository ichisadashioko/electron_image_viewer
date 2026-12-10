// unrar_sys only builds isnt.cpp when the *host* is Windows (`#[cfg(windows)]` in its
// build.rs), so cross compiling from Linux leaves these two symbols undefined.
// Same signatures as vendor/unrar/isnt.hpp; any modern Windows is at least Windows 10.
#include <windows.h>

DWORD WinNT() { return 0x0a00; }

bool IsWindows11OrGreater() { return false; }
