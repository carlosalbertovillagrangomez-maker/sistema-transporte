#!/usr/bin/env python3
"""Package the Despachador for an isolated cPanel document root."""
import argparse
from pathlib import Path
from zipfile import ZIP_DEFLATED, ZipFile

parser = argparse.ArgumentParser()
parser.add_argument('output', type=Path)
args = parser.parse_args()
source = Path(__file__).resolve().parent
build = source.parents[1] / 'dist'
if not (build / 'index.html').is_file():
    parser.error('Build the Despachador before packaging it.')
with ZipFile(args.output, 'w', ZIP_DEFLATED) as archive:
    for base, destination in [(build, 'public'), (source / 'public', 'public'), (source / 'server', 'server')]:
        for file in sorted(base.rglob('*')):
            if file.is_file() and not file.is_symlink():
                archive.write(file, f'{destination}/{file.relative_to(base).as_posix()}')
    archive.write(source / 'settings.example.json', 'settings.example.json')
    archive.write(source / 'cloudflare-queue.example.json', 'cloudflare-queue.example.json')
    archive.write(source.parent / 'cloudflare-whatsapp' / 'README.md', 'CLOUDFLARE.md')
    archive.write(source / 'README.md', 'README.md')

    archive.write(source / 'whatsapp-automation.example.json', 'whatsapp-automation.example.json')
    archive.write(source / 'AUTOMATIZACION_QA.md', 'AUTOMATIZACION_QA.md')
