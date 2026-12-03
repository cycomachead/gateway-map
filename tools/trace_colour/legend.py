"""The fill colours of the website floor plans, and what each one shades.

The plans (`floorplans/architect-pdfs/lowres-website-images/*.png`) are flat-shaded: every
kind of space has its own fill, drawn under black line work and white furniture. A pixel is
told apart by its hue and saturation (the fills are light, so their value says little, and
the piazzas' gold and the offices' blue run through a slight gradient):

    name      hue (degrees)  saturation     shades
    white     any            < 0.03         the atrium's opening, parapets, blank rooms (and furniture)
    grey      any            < 0.03         cores, plant and service rooms, the skylight
    hall      28–62          0.025–0.065    the hallways of the wings, the roof terrace
    cream     28–62          0.065–0.20     the piazza's circulation, lobbies
    tan       28–40          ≥ 0.20         flexible work areas, the cafe's seating
    amber     40–47          ≥ 0.28         lecture halls and classrooms
    gold      47–62          ≥ 0.28         the piazzas (informal collaboration) and open study
    green     68–100         ≥ 0.10         research labs, project rooms
    blue      190–215        ≥ 0.15         offices and open offices
    paleblue  190–215        0.025–0.15     meeting rooms
    lavender  232–258        ≥ 0.03         the recording studio's rooms
    pink      315–345        ≥ 0.15         social kitchens, the event space
    palepink  315–345        0.04–0.15      working lounges

Everything else is `neutral`: line work, furniture outlines, hatching, and the mixed pixels
where a line meets a fill. `outside` is the picture's transparent surround.
"""
from collections import namedtuple

Fill = namedtuple('Fill', 'name hue sat val shades show')

NEUTRAL, OUTSIDE = 'neutral', 'outside'

# First match wins. `hue` is a (from, to) range in degrees or None for any; `sat` and `val`
# are (from, to) ranges, `to` excluded. `show` is the colour the preview paints the fill in.
FILLS = [
    Fill('white', None, (0.0, 0.03), (0.985, 1.01), 'openings, parapets, blank rooms', (250, 250, 250)),
    Fill('grey', None, (0.0, 0.03), (0.70, 0.90), 'cores, plant and service rooms', (170, 170, 170)),
    Fill('hall', (28, 62), (0.025, 0.065), (0.84, 1.01), 'hallways, the roof terrace', (255, 252, 240)),
    Fill('cream', (28, 62), (0.065, 0.20), (0.84, 1.01), 'piazza circulation, lobbies', (253, 247, 223)),
    Fill('tan', (28, 40), (0.20, 1.01), (0.84, 1.01), 'flexible work areas, cafe seating', (200, 150, 100)),
    Fill('amber', (40, 47), (0.28, 1.01), (0.84, 1.01), 'lecture halls, classrooms', (240, 160, 40)),
    Fill('gold', (47, 62), (0.28, 1.01), (0.84, 1.01), 'piazzas, open study', (214, 190, 60)),
    Fill('green', (68, 100), (0.10, 1.01), (0.84, 1.01), 'research labs, project rooms', (150, 200, 110)),
    Fill('blue', (190, 215), (0.15, 1.01), (0.84, 1.01), 'offices, open offices', (120, 180, 230)),
    Fill('paleblue', (190, 215), (0.025, 0.15), (0.84, 1.01), 'meeting rooms', (200, 230, 250)),
    Fill('lavender', (232, 258), (0.03, 1.01), (0.84, 1.01), 'the recording studio', (190, 185, 235)),
    Fill('pink', (315, 345), (0.15, 1.01), (0.84, 1.01), 'social kitchens, the event space', (220, 110, 170)),
    Fill('palepink', (315, 345), (0.04, 0.15), (0.84, 1.01), 'working lounges', (245, 205, 225)),
]

NAMES = [NEUTRAL, OUTSIDE] + [f.name for f in FILLS]
INDEX = {name: i for i, name in enumerate(NAMES)}
SHOW = {NEUTRAL: (0, 0, 0), OUTSIDE: (255, 255, 255), **{f.name: f.show for f in FILLS}}

# The fills that shade the places students sit in the open: trace.py traces their regions as
# smooth shapes, and the emitter (tools/trace_cad/colour.py) draws the piazzas from them.
STUDENT_FILLS = ('gold',)
