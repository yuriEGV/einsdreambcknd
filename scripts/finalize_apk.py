#!/usr/bin/env python3
"""
finalize_apk.py  --  prepares a clean, installable Einsdream APK (unsigned, unaligned).

Why this exists
---------------
The previous pipeline re-patched the *previous output* over and over. That left behind
stale JAR signature files (META-INF/MANIFEST.MF + *.SF + *.RSA that no longer matched the
content), a hard-coded versionCode=1 and a versionName that could never change length.
Some OEM package installers (Xiaomi/Redmi/POCO, Oppo/Realme, Vivo, Samsung "Auto Blocker")
pre-validate those leftovers and answer: "la app no se instaló porque el paquete no es válido".

This script always starts from the pristine base APK and:
  1. removes EVERY META-INF signature artefact (MANIFEST.MF, *.SF, *.RSA, *.DSA, *.EC, *.idsig)
  2. optionally drops unused ABIs (default: 32-bit x86, which no real phone uses)
  3. injects the Hermes bundle STORED (uncompressed) so Hermes can mmap it
  4. rewrites AndroidManifest.xml versionCode / versionName properly (string-pool aware)
  5. updates "version"/"versionCode" in assets/app.config
Signing + zipalign are done afterwards by build-tools (see .github/workflows/build-apk.yml).
"""
import argparse
import re
import struct
import sys
import zipfile

RES_XML_TYPE = 0x0003
RES_STRING_POOL_TYPE = 0x0001
RES_XML_RESOURCE_MAP_TYPE = 0x0180
RES_XML_START_ELEMENT_TYPE = 0x0102

ATTR_VERSION_CODE = 0x0101021B
ATTR_VERSION_NAME = 0x0101021C
TYPE_STRING = 0x03
TYPE_INT_DEC = 0x10

UTF8_FLAG = 0x100
FIXED_DATE = (2026, 1, 1, 0, 0, 0)


# ───────────────────────── Binary XML (AXML) helpers ─────────────────────────
def _read_len16(b, o):
    n = struct.unpack_from('<H', b, o)[0]
    if n & 0x8000:
        n = ((n & 0x7FFF) << 16) | struct.unpack_from('<H', b, o + 2)[0]
        return n, o + 4
    return n, o + 2


def _read_len8(b, o):
    n = b[o]
    if n & 0x80:
        n = ((n & 0x7F) << 8) | b[o + 1]
        return n, o + 2
    return n, o + 1


def parse_pool(b, off):
    """Returns (strings, flags, chunk_size). Style spans are not supported (manifests have none)."""
    _type, _hs, size, count, style_count, flags, strings_start, _styles_start = struct.unpack_from(
        '<HHIIIIII', b, off)
    if style_count:
        raise ValueError('string pool with styles is not supported')
    offsets = struct.unpack_from('<%dI' % count, b, off + 28)
    base = off + strings_start
    out = []
    for so in offsets:
        p = base + so
        if flags & UTF8_FLAG:
            _chars, p = _read_len8(b, p)
            blen, p = _read_len8(b, p)
            out.append(bytes(b[p:p + blen]).decode('utf-8'))
        else:
            chars, p = _read_len16(b, p)
            out.append(bytes(b[p:p + chars * 2]).decode('utf-16le'))
    return out, flags, size


def build_pool(strings, flags):
    data = bytearray()
    offsets = []
    for s in strings:
        offsets.append(len(data))
        if flags & UTF8_FLAG:
            raw = s.encode('utf-8')
            for n in (len(s), len(raw)):
                data += bytes([n]) if n < 0x80 else bytes([0x80 | (n >> 8), n & 0xFF])
            data += raw + b'\x00'
        else:
            raw = s.encode('utf-16le')
            n = len(s)
            data += struct.pack('<H', n) if n < 0x8000 else struct.pack(
                '<HH', 0x8000 | (n >> 16), n & 0xFFFF)
            data += raw + b'\x00\x00'
    while len(data) % 4:
        data += b'\x00'
    header_size = 28
    strings_start = header_size + 4 * len(strings)
    size = strings_start + len(data)
    head = struct.pack('<HHIIIIII', RES_STRING_POOL_TYPE, header_size, size, len(strings), 0,
                       flags, strings_start, 0)
    return head + struct.pack('<%dI' % len(strings), *offsets) + bytes(data)


def patch_manifest(manifest: bytes, version_name: str, version_code: int) -> bytes:
    b = bytearray(manifest)
    if struct.unpack_from('<H', b, 0)[0] != RES_XML_TYPE:
        raise ValueError('AndroidManifest.xml is not binary XML')
    pool_off = 8
    strings, flags, pool_size = parse_pool(b, pool_off)

    # Locate resource map (maps string index -> android:attr resource id)
    p = pool_off + pool_size
    res_ids = []
    while p < len(b):
        ctype, _hs, csize = struct.unpack_from('<HHI', b, p)
        if ctype == RES_XML_RESOURCE_MAP_TYPE:
            res_ids = list(struct.unpack_from('<%dI' % ((csize - 8) // 4), b, p + 8))
            break
        p += csize
    if not res_ids:
        raise ValueError('resource map not found')

    # Append the new versionName string (never mutate a possibly shared string)
    new_idx = len(strings)
    strings.append(version_name)

    # Walk to the first start element (<manifest>) and patch its attributes
    p = pool_off + pool_size
    patched = {'code': False, 'name': False}
    while p < len(b):
        ctype, _hs, csize = struct.unpack_from('<HHI', b, p)
        if ctype == RES_XML_START_ELEMENT_TYPE:
            ext = p + 16
            attr_start, attr_size, attr_count = struct.unpack_from('<HHH', b, ext + 8)
            for i in range(attr_count):
                a = ext + attr_start + i * attr_size
                _ns, name_idx, raw_val, _sz, _r0, dtype, data = struct.unpack_from('<IIIHBBI', b, a)
                rid = res_ids[name_idx] if name_idx < len(res_ids) else 0
                if rid == ATTR_VERSION_CODE:
                    struct.pack_into('<IHBBI', b, a + 8, 0xFFFFFFFF, 8, 0, TYPE_INT_DEC,
                                     version_code)
                    patched['code'] = True
                elif rid == ATTR_VERSION_NAME:
                    struct.pack_into('<IHBBI', b, a + 8, new_idx, 8, 0, TYPE_STRING, new_idx)
                    patched['name'] = True
            break  # only <manifest>
        p += csize
    if not all(patched.values()):
        raise ValueError('versionCode/versionName attributes not found in <manifest>: %r' % patched)

    new_pool = build_pool(strings, flags)
    out = bytes(b[:pool_off]) + new_pool + bytes(b[pool_off + pool_size:])
    out = bytearray(out)
    struct.pack_into('<I', out, 4, len(out))  # file size
    return bytes(out)


# ──────────────────────────────── APK helpers ────────────────────────────────
SIG_RE = re.compile(r'^META-INF/(MANIFEST\.MF|[^/]+\.(SF|RSA|DSA|EC)|[^/]+\.idsig)$', re.I)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--base', required=True, help='pristine base APK (read only)')
    ap.add_argument('--out', required=True, help='output unsigned APK')
    ap.add_argument('--bundle', help='Hermes bytecode bundle to inject')
    ap.add_argument('--version-name', required=True)
    ap.add_argument('--version-code', type=int, required=True)
    ap.add_argument('--drop-abi', action='append', default=['x86'],
                    help='ABI folder(s) to drop from lib/ (default: x86)')
    args = ap.parse_args()

    bundle = None
    if args.bundle:
        with open(args.bundle, 'rb') as f:
            bundle = f.read()
        if bundle[:8].hex() != 'c61fbc03c103191f':
            sys.exit('Invalid Hermes bytecode header: ' + bundle[:8].hex())

    drop_prefixes = tuple('lib/%s/' % a for a in args.drop_abi)
    removed_sig = removed_abi = 0
    names_written = set()

    with zipfile.ZipFile(args.base) as zin, zipfile.ZipFile(
            args.out, 'w', zipfile.ZIP_DEFLATED, allowZip64=False) as zout:
        for info in zin.infolist():
            name = info.filename
            if name.endswith('/'):
                continue
            if SIG_RE.match(name):
                removed_sig += 1
                continue
            if name.startswith(drop_prefixes):
                removed_abi += 1
                continue
            data = zin.read(name)
            ctype = info.compress_type
            if name == 'assets/index.android.bundle' and bundle is not None:
                data, ctype = bundle, zipfile.ZIP_STORED
            elif name == 'AndroidManifest.xml':
                data = patch_manifest(data, args.version_name, args.version_code)
                ctype = zipfile.ZIP_DEFLATED
            elif name == 'assets/app.config':
                txt = data.decode('utf-8')
                txt = re.sub(r'("version"\s*:\s*)"[^"]*"', r'\1"%s"' % args.version_name, txt, count=1)
                txt = re.sub(r'("versionCode"\s*:\s*)\d+', r'\g<1>%d' % args.version_code, txt, count=1)
                data = txt.encode('utf-8')
            elif name == 'resources.arsc' or name.endswith('.so'):
                ctype = zipfile.ZIP_STORED  # required uncompressed for Android 11+ / mmap'd libs
            zi = zipfile.ZipInfo(name, FIXED_DATE)
            zi.compress_type = ctype
            zi.external_attr = 0o644 << 16
            zout.writestr(zi, data)
            names_written.add(name)

    required = ['AndroidManifest.xml', 'resources.arsc', 'classes.dex',
                'assets/index.android.bundle',
                'META-INF/services/kotlinx.coroutines.internal.MainDispatcherFactory']
    missing = [r for r in required if r not in names_written]
    if missing:
        sys.exit('CRITICAL: missing entries in output APK: %s' % missing)
    print('OK: %s  (removed %d signature files, %d files of dropped ABIs)' % (
        args.out, removed_sig, removed_abi))


if __name__ == '__main__':
    main()
