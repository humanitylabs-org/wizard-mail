"""Made-up newsletters for the reader's fit (#80): each one is wider than a phone in its own way. Every line of text is
fictional; `EDGE` words sit at the right edge, where the reader used to cut them off."""

PIC = 'https://pictures.example/wide.png'
LINK = 'https://news.example/' + 'averylongpathwithoutanybreak' * 6
LOREM = ('The garden opens again on Saturday, with a new path along the water and a small stage under the oak. '
         'Bring a friend, a blanket and something warm to drink. ')


def nested(inner, width=600, pad=30):
    """The usual newsletter skeleton: fixed-width tables inside each other, sized in attributes and in styles."""
    return (f'<table width="100%" bgcolor="#eef1f4"><tr><td align="center"><table width="{width}" style="width:{width}px;'
            f'min-width:{width}px;background:#fff" cellpadding="0" cellspacing="0"><tr><td width="{width}" style="padding:20px {pad}px">'
            f'<table width="{width - 2 * pad}" style="width:{width - 2 * pad}px !important"><tr><td>{inner}</td></tr></table>'
            '</td></tr></table></td></tr></table>')


FIXED = nested(
    '<h1 style="font-size:30px;white-space:nowrap">Your garden is ready for the weekend EDGE</h1>'
    f'<p style="width:540px">{LOREM * 2}</p>'
    f'<img src="{PIC}" width="1200" height="400" style="width:1200px;max-width:none" alt="A wide picture of the garden">'
    f'<p>Read it here: <a href="{LINK}">{LINK}</a></p>'
    '<table width="540"><tr><td width="270" style="width:270px;padding:10px">Left column with a short text</td>'
    '<td width="270" style="width:270px;padding:10px">Right column with a short text EDGE</td></tr></table>'
    '<div style="height:44px;overflow:hidden;white-space:nowrap;width:540px;background:#dde">One long line in a box with a fixed height that must not lose its last word EDGE</div>'
    '<p>The very last line.</p>')

MANY_COLUMNS = nested(
    '<table width="540"><tr>' + ''.join(f'<td style="padding:0 14px;white-space:nowrap"><a href="https://news.example/{w}">{w}</a></td>'
                                        for w in ('Arrivals', 'Gardening', 'Accessories', 'Furniture', 'Outdoors', 'Clearance')) + '</tr></table>'
    f'<p style="color:#334">{LOREM}</p>')

# Nothing to reflow: every line is pinned to a place on a 640 px page.
PINNED = ('<div style="position:relative;width:640px;height:900px;background:#123;color:#fff">'
          '<div style="position:absolute;left:24px;top:20px;width:280px;font-size:22px">Pinned headline on the left</div>'
          f'<div style="position:absolute;left:330px;top:20px;width:290px">{LOREM}EDGE</div>'
          '<div style="position:absolute;left:330px;top:400px;width:290px"><a href="https://news.example/pinned">Reserve a place</a></div>'
          '<div style="position:absolute;left:24px;top:820px;width:600px">The very last line.</div></div>')

CLIPPED = ('<style>body{color:#fff;background:#222} .page{width:680px;overflow:hidden} .col{float:left;width:340px !important}</style>'
           f'<div class="page"><div class="col">{LOREM}</div><div class="col">{LOREM}EDGE</div></div>')

RTL = ('<div dir="rtl"><table width="640" style="min-width:640px"><tr><td style="width:640px">'
       '<p style="width:620px">\u05d4\u05d2\u05df \u05e0\u05e4\u05ea\u05d7 \u05e9\u05d5\u05d1 \u05d1\u05e9\u05d1\u05ea \u05e2\u05dd \u05e9\u05d1\u05d9\u05dc \u05d7\u05d3\u05e9 \u05dc\u05d9\u05d3 \u05d4\u05de\u05d9\u05dd '
       '\u05d5\u05d1\u05de\u05d4 \u05e7\u05d8\u05e0\u05d4 \u05de\u05ea\u05d7\u05ea \u05dc\u05e2\u05e5 EDGE</p></td></tr></table></div>')

HIDDEN = ('<div style="display:none">SECRETPREHEADER one</div><div style="max-height:0;overflow:hidden;white-space:nowrap">SECRETPREHEADER two that is long enough to be far wider than any phone screen in the world</div>'
          '<div style="visibility:hidden">SECRETPREHEADER three</div><div style="font-size:1px;color:#fff">SECRETPREHEADER four</div>')

NORMAL = f'<h2>A short note</h2><p>{LOREM}</p><ul><li>One</li><li>Two</li></ul><p><a href="https://news.example/ok">A link</a></p>'

ALL = {'fixed': HIDDEN + FIXED, 'columns': MANY_COLUMNS, 'pinned': HIDDEN + PINNED, 'clipped': CLIPPED, 'rtl': RTL, 'normal': NORMAL}
