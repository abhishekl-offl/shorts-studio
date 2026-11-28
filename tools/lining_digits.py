"""Make a copy of a font whose plain digits are its lining figures (Raleway's default digits are old-style: they
rise and drop like lowercase letters, and a canvas cannot switch them, so the copy does it in the font itself).

    python3 tools/lining_digits.py web/editor/fonts/Raleway-400-700-latin.woff2 web/editor/fonts/Raleway-400-700-latin-lnum.woff2

Needs fontTools. WOFF2 needs brotli; when the Python module is missing, Node's built-in brotli is used instead.
"""
import subprocess
import sys
import types

try:
    import brotli  # noqa: F401
except ImportError:  # use Node's zlib brotli through a tiny stand-in module
    def _node(op, data):
        js = f"process.stdout.write(require('zlib').{op}(require('fs').readFileSync(0)))"
        return subprocess.run(['node', '-e', js], input=data, capture_output=True, check=True).stdout

    shim = types.ModuleType('brotli')
    shim.decompress = lambda data: _node('brotliDecompressSync', data)
    shim.compress = lambda data, **kw: _node('brotliCompressSync', data)
    shim.MODE_GENERIC, shim.MODE_TEXT, shim.MODE_FONT = 0, 1, 2
    sys.modules['brotli'] = shim

from fontTools.ttLib import TTFont  # noqa: E402

src, out = sys.argv[1], sys.argv[2]
font = TTFont(src)
gsub = font['GSUB'].table
lookups = set()
for rec in gsub.FeatureList.FeatureRecord:
    if rec.FeatureTag == 'lnum':
        lookups.update(rec.Feature.LookupListIndex)
if not lookups:
    sys.exit('This font has no lining figures (no lnum feature).')
mapping = {}
for i in sorted(lookups):
    lookup = gsub.LookupList.Lookup[i]
    for sub in lookup.SubTable:
        if lookup.LookupType == 7:  # extension
            sub = sub.ExtSubTable
        mapping.update(getattr(sub, 'mapping', {}) or {})
changed = []
for table in font['cmap'].tables:
    for code in list(table.cmap):
        if 0x30 <= code <= 0x39 and table.cmap[code] in mapping:
            table.cmap[code] = mapping[table.cmap[code]]
            changed.append(chr(code))
if not changed:
    sys.exit('No digits were changed.')
font.flavor = 'woff2' if out.endswith('.woff2') else ('woff' if out.endswith('.woff') else None)
font.save(out)
print(f'{out}: digits {"".join(sorted(set(changed)))} now use lining figures')
