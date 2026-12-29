"""Check the compiled NSIS control stream, then compare payloads with this build.
Usage: python3 scripts/check-nsis-workbench.py SETUP_EXE MAIN_EXE
Requires 7z. This does not run the installer or prove Windows behavior.
"""
import argparse
import hashlib
import lzma
from pathlib import Path
import struct
import subprocess
import tempfile


def check_control_stream(setup):
    # NSIS solid LZMA prepends the size of its instruction and string tables.
    # Restrict the search to these tables. Searching the DLLs in the payload
    # would flag unreferenced exports from the Tauri process plugin.
    data = setup.read_bytes()
    start = data.index(b"\xef\xbe\xad\xdeNullsoftInst") - 4
    size, = struct.unpack_from("<I", data, start + 20)
    chunk = data[start + 28:]
    dictionary = int.from_bytes(chunk[1:5], "little")
    if chunk[0] != 0x5d or not 0 < size <= 16 << 20 or not 0 < dictionary <= 128 << 20:
        raise ValueError("Unsupported NSIS compression/header")
    decoder = lzma.LZMADecompressor(format=lzma.FORMAT_RAW, filters=[
        {"id": lzma.FILTER_LZMA1, "dict_size": dictionary}
    ])
    raw = decoder.decompress(chunk[5:], max_length=size + 4)
    if len(raw) != size + 4 or int.from_bytes(raw[:4], "little") != size:
        raise ValueError("Invalid NSIS control stream")
    if "KillProcess".encode("utf-16le") in raw:
        raise ValueError("Installer still references KillProcess")
    if "MicrosoftEdgeWebview2Setup.exe".lower().encode("utf-16le") in raw.lower():
        raise ValueError("Installer still references the online WebView2 bootstrapper")
    for marker in ("FindProcessCurrentUser", "Save your work and exit U-King", "--webview2-install", "--yes"):
        if marker.encode("utf-16le") not in raw:
            raise ValueError(f"Missing installer check: {marker}")


def inventory(root):
    return {p.relative_to(root): hashlib.sha256(p.read_bytes()).hexdigest()
            for p in root.rglob("*") if p.is_file()}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("setup", type=Path)
    parser.add_argument("exe", type=Path)
    args = parser.parse_args()
    check_control_stream(args.setup)
    expected = inventory(Path(__file__).resolve().parents[1] / "src-tauri" / "skills")
    with tempfile.TemporaryDirectory() as tmp:
        subprocess.run(["7z", "x", "-y", "-o" + tmp, str(args.setup.resolve())],
                       check=True, stdout=subprocess.DEVNULL, timeout=90)
        exe = args.exe.read_bytes()
        # Tauri patches one fixed-width tag for the installer, then restores
        # the standalone file to UNK. No other byte may change.
        payload = (Path(tmp) / "u-king-mini.exe").read_bytes()
        tag = b"__TAURI_BUNDLE_TYPE_VAR_UNK"
        if exe != payload:
            exe = exe.replace(tag, b"__TAURI_BUNDLE_TYPE_VAR_NSS", 1)
        if not exe.startswith(b"MZ") or exe != payload:
            raise ValueError("Main executable mismatch")
        preflight = Path(tmp) / "$PLUGINSDIR" / "uking-runtime-check.exe"
        if preflight.read_bytes() != payload:
            raise ValueError("WebView2 preflight helper does not match the app")
        if not expected or expected != inventory(Path(tmp) / "skills"):
            raise ValueError("Bundled skill files differ from source")
    print(f"PASS NSIS process guard, WebView2 preflight, executable and {len(expected)} skill files")


if __name__ == "__main__":
    main()
