#!/usr/bin/env python3
"""Merges both GTK 4 variants into one stylesheet for ~/.config/gtk-4.0/gtk.css.

Usage: universal-gtk4.py <first variant's gtk.css> <other variant's gtk.css> <light|dark: the other one>

Images go inside, because Snaps may read the stylesheet of the user but nothing next to it. The
other variant is a media query, so apps switch along with the system. GTK before 4.20 does not
know those and keeps to the first variant.
"""
import base64
import pathlib
import re
import sys

TYPES = {'.svg': 'image/svg+xml', '.png': 'image/png'}


def inline(path):
    folder = pathlib.Path(path).parent

    def embed(name, change=lambda data: data):
        file = folder / name
        data = base64.b64encode(change(file.read_bytes())).decode()
        return f'url("data:{TYPES[file.suffix]};base64,{data}")'

    def white(data):
        data = re.sub(rb'(fill[:=]"?)#[0-9a-fA-F]{6}', rb'\1#ffffff', data)
        # Shapes without a color of their own are black unless told otherwise.
        return data.replace(b'<svg', b'<svg fill="#ffffff"', 1)

    css = pathlib.Path(path).read_text()
    # GTK does not recolor embedded images. The ones we have are white in both variants.
    css = re.sub(r'-gtk-recolor\(url\("([^"]+)"\)\)', lambda match: embed(match[1], white), css)
    return re.sub(r'url\("((?:assets|windows-assets)/[^"]+)"\)', lambda match: embed(match[1]), css)


first, other, scheme = sys.argv[1:]
print(inline(first))
print(f'@media (prefers-color-scheme: {scheme}) {{\n{inline(other)}\n}}')
