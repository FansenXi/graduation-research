"""Swept clearance for a rectangular vehicle on an arc-length polyline."""

from bisect import bisect_right
from dataclasses import dataclass
import math


@dataclass(frozen=True)
class Pose:
    x: float
    y: float
    yaw: float


def lerp(a, b, u):
    return tuple(x + u*(y-x) for x, y in zip(a, b, strict=True))


class Route:
    def __init__(self, points, stations=None):
        self.points = [tuple(point) for point in points]
        if len(self.points) < 2 or any(len(p) != 2 or not all(map(math.isfinite, p)) for p in self.points):
            raise ValueError("Expected at least two finite 2D route points")
        self.s = [0.]
        self.yaw = []
        for a, b in zip(self.points, self.points[1:]):
            dx, dy = (b[0]-a[0], b[1]-a[1])
            distance = math.hypot(dx, dy)
            if distance <= 1e-9:
                raise ValueError("The route contains a repeated adjacent station")
            self.s.append(self.s[-1]+distance)
            self.yaw.append(math.atan2(dy, dx))
        if stations is not None and (len(stations) != len(self.s)
                                     or any(abs(a-b) > 1e-4 for a, b in zip(stations, self.s))):
            raise ValueError("Registry stations disagree with the recorded route geometry")

    def index(self, distance):
        if not 0 <= distance <= self.s[-1]:
            raise ValueError("Requested pose lies outside the recorded route")
        return min(bisect_right(self.s, distance)-1, len(self.yaw)-1)

    def pose(self, distance, segment=None):
        i = self.index(distance) if segment is None else segment
        u = (distance-self.s[i])/(self.s[i+1]-self.s[i])
        x, y = lerp(self.points[i], self.points[i+1], u)
        return Pose(x, y, self.yaw[i])


def local(pose, target):
    dx, dy = target[0]-pose.x, target[1]-pose.y
    c, s = math.cos(pose.yaw), math.sin(pose.yaw)
    return c*dx+s*dy, -s*dx+c*dy


def heading_delta(a, b):
    return abs(math.atan2(math.sin(b-a), math.cos(b-a)))


def corner_bound(route, station, point, footprint, sweep):
    """Bound rotations between the adjacent tangents about one fixed vehicle center."""
    i = bisect_right(route.s, station)-1
    hx, hy, radius = footprint
    old = local(route.pose(station, i-1), point)
    new = local(route.pose(station, i), point)
    angle = heading_delta(route.yaw[i-1], route.yaw[i])
    # Any intermediate orientation is at most angle/2 from the closer tangent.
    gap = min(sweep(old, old, hx, hy, radius), sweep(new, new, hx, hy, radius))
    return gap - 2*math.hypot(hx, hy)*math.sin(angle/4)


def clearance(route, start, end, p0, p1, footprint, sweep):
    """Return a lower bound on clearance through the surveyed part of a tick."""
    if end < start - 1e-7:
        raise ValueError("A forward path returned decreasing arc length")
    end = max(start, end)
    limit = route.s[-1]
    if start > limit or start == limit < end:
        return None
    if end == start:
        if start in route.s[1:-1]:
            # Preserve both possible tangent orientations at an exact stationary knot.
            i = route.index(start)
            return min(sweep(local(route.pose(start, j), p0), local(route.pose(end, j), p1), *footprint)
                       for j in (i-1, i))
        a, b = local(route.pose(start), p0), local(route.pose(end), p1)
        return sweep(a, b, *footprint)
    covered = min(end, limit)
    corners = [s for s in route.s[1:-1] if start < s <= covered]
    cuts = [start, *[s for s in corners if s < covered], covered]
    gaps = []
    for a, b in zip(cuts, cuts[1:]):
        segment = route.index((a+b)/2)
        pose0, pose1 = route.pose(a, segment), route.pose(b, segment)
        pa = lerp(p0, p1, (a-start)/(end-start))
        pb = lerp(p0, p1, (b-start)/(end-start))
        gaps.append(sweep(local(pose0, pa), local(pose1, pb), *footprint))
    gaps.extend(corner_bound(route, s, lerp(p0, p1, (s-start)/(end-start)), footprint, sweep)
                for s in corners)
    return min(gaps)


def series(route, vehicles, walk, footprint, sweep):
    return [clearance(route, a.x, b.x, p, q, footprint, sweep)
            for a, b, p, q in zip(vehicles, vehicles[1:], walk, walk[1:])]


def verify_geometry(sweep):
    footprint = (2.45, 1., .35)
    straight = Route([(0., 0.), (5., 0.), (12., 0.)])
    assert math.isclose(clearance(straight, 0., 8., (3., 2.), (3., 2.), footprint, sweep), .65)
    assert math.isclose(clearance(straight, 0., 8., (3., 0.), (3., 0.), footprint, sweep), -.35)
    assert clearance(straight, 12., 13., (3., 0.), (3., 0.), footprint, sweep) is None
    assert math.isclose(clearance(straight, 11., 13., (12., 2.), (12., 0.), footprint, sweep), -.35)
    turn = Route([(0., 0.), (5., 0.), (5., 8.)])
    point = (6., 2.)
    bound = corner_bound(turn, 5., point, footprint, sweep)
    dense = []
    for j in range(1001):
        p = local(Pose(5., 0., j*math.pi/2000), point)
        dense.append(sweep(p, p, *footprint))
    assert bound <= min(dense)
    assert clearance(turn, 4., 7., point, point, footprint, sweep) <= bound
    return 6
