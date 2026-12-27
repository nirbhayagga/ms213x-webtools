#!/usr/bin/env python3
# SPDX-License-Identifier: MIT
#
# Draws the two pictures that cannot be written by hand: og.png (the 1200x630 preview that chat
# and social sites show for a link to the page) and favicon.ico (for what does not take
# favicon.svg). Both repeat favicon.svg's drawing in the colours of style.css. The results are
# committed; run this again only when the name, the line under it or the icon changes:
#
#   python3 scripts/make-images.py
#
# Needs Pillow and one of the fonts below. Not run by CI or by the deploy.

import os
import sys
from PIL import Image, ImageDraw, ImageFont

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
BG, RAISED, FG, MUTED, LINE = '#161616', '#1f1f1f', '#e6e6e6', '#9a9a9a', '#333333'

NAME = 'open-ms2130 web tools'
WHAT = ['Write open firmware to MS2130 and MS2131 HDMI capture',
        'cards, see their status and change their settings.',
        'Right from the browser, nothing to install.']
FOOT = 'ms213x-webtools.pages.dev'

FONTS = [  # (file, variation for bold or None, variation for regular or None)
    ('/usr/share/fonts/adwaita-sans-fonts/AdwaitaSans-Regular.ttf', 'Bold', 'Regular'),
    ('/usr/share/fonts/dejavu-sans-fonts/DejaVuSans.ttf', None, None),
    ('/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf', None, None),
]


def font(size, bold):
    for path, b, r in FONTS:
        if not os.path.exists(path):
            continue
        if b is None and bold:
            path = path.replace('DejaVuSans.ttf', 'DejaVuSans-Bold.ttf')
        f = ImageFont.truetype(path, size)
        if b is not None:
            f.set_variation_by_name(b if bold else r)
        return f
    sys.exit('none of the fonts in FONTS is installed')


def icon(px):
    """favicon.svg (a 32-unit square), drawn px wide; 4x oversampled, then scaled down"""
    s = px * 4 / 32
    im = Image.new('RGBA', (px * 4, px * 4), (0, 0, 0, 0))
    d = ImageDraw.Draw(im)
    d.rounded_rectangle([0, 0, px * 4 - 1, px * 4 - 1], radius=6 * s, fill=BG)
    shape = [(6, 11), (26, 11), (26, 17), (22, 22), (10, 22), (6, 17), (6, 11), (26, 11)]
    d.line([(x * s, y * s) for x, y in shape], fill=FG, width=round(2 * s), joint='curve')
    d.line([(11 * s, 15.5 * s), (21 * s, 15.5 * s)], fill=FG, width=round(2 * s))
    for x in (11, 21):
        d.ellipse([(x - 1) * s, 14.5 * s, (x + 1) * s, 16.5 * s], fill=FG)
    return im.resize((px, px), Image.LANCZOS)


def og():
    im = Image.new('RGB', (1200, 630), BG)
    d = ImageDraw.Draw(im)
    d.rounded_rectangle([40, 40, 1159, 589], radius=16, fill=RAISED, outline=LINE, width=2)
    big = icon(120)
    # the icon's own square is the page's background colour; give it an edge on the panel
    im.paste(big, (100, 100), big)
    d.rounded_rectangle([100, 100, 219, 219], radius=22, outline=LINE, width=2)
    d.text((100, 262), NAME, font=font(84, True), fill=FG)
    y = 384
    for line in WHAT:
        d.text((100, y), line, font=font(35, False), fill=MUTED)
        y += 48
    d.text((1100, 160), FOOT, font=font(28, False), fill=MUTED, anchor='rm')
    return im


og().save(os.path.join(ROOT, 'og.png'), optimize=True)
icon(64).save(os.path.join(ROOT, 'favicon.ico'), sizes=[(16, 16), (32, 32), (48, 48)])
print('wrote og.png and favicon.ico')
