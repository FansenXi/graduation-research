"""Read-only pixel check for everymarker captures, using Python 3 and Pillow."""
import json
import math
from pathlib import Path
import sys
from PIL import Image


def inspect_point(image, x, y):
    # Measure the fully painted part of the golden outer ring. Ignore the
    # filled centre, the edge of the adjacent title and anti-aliased strokes.
    pixels = []
    sectors = set()
    for row in range(y - 17, y + 17):
        for col in range(x - 17, x + 17):
            dx, dy = col + .5 - x, row + .5 - y
            if not 12 <= math.hypot(dx, dy) <= 16:
                continue
            red, green, blue = image.getpixel((col, row))[:3]
            if red > 225 and green > 175 and 115 <= blue < 155:
                sectors.add(math.floor(math.atan2(dy, dx) * 6 / math.pi))
                pixels.append((dx, dy))
    assert len(sectors) == 12 and len(pixels) >= 60, (x, y, len(sectors), len(pixels))
    dx, dy = (sum(axis) / len(pixels) for axis in zip(*pixels))
    return dict(pixels=len(pixels), sectors=len(sectors), centroidOffset=round(math.hypot(dx, dy), 3))


def verify(folder):
    run = json.loads((folder / 'steps.json').read_text(encoding='utf-8'))
    assert run['outcome'] == 'passed'
    lines = folder.with_suffix('.log').read_text(encoding='utf-8').splitlines()
    points = [json.loads(line[3:]) for line in lines if line.startswith('点选 ')]
    assert len(points) == len(run['steps']) - 4 == 52
    for point, step in zip(points, run['steps'][3:-1]):
        x, y, name = point['x'], point['y'], point['name']
        assert f'({x}, {y})' in step['action'] and point['valid']
        with Image.open(folder / step['image']) as image:
            result = inspect_point(image, x, y)
        print(json.dumps(dict(width=run['width'], image=step['image'], x=x, y=y, name=name,
                              **result), ensure_ascii=False))


if __name__ == '__main__':
    for folder in sys.argv[1:]:
        verify(Path(folder))
