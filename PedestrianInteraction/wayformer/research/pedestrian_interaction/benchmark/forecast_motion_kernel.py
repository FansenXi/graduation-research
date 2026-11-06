"""Compiled frozen motion rules for complete regular-grid forecast trajectories."""
import math
import numpy as np
from numba import njit


@njit
def _norm(x, y):return math.sqrt(x*x + y*y)


@njit
def _refine(xy, first, last, kind, p):
    # p: dt, low speed, moving speed, low duration steps, moving steps,
    # subwindow steps, search pad steps, min fit count, radius multiplier,
    # cost multiplier, numeric epsilon.
    dt, low, moving = p[0], p[1], p[2];low_steps, moving_steps = int(p[3]), int(p[4])
    sub, pad, count_min = int(p[5]), int(p[6]), int(p[7]);length = len(xy)
    before = low_steps if kind == 0 else moving_steps
    after = moving_steps if kind == 0 else low_steps
    fit_first, fit_last = max(0, first-pad-before), min(length-1, last+pad+after)
    fit_count = fit_last-fit_first+1
    if fit_count < count_min:return False, 0., 0., 0.
    meanx, meany = 0., 0.
    for j in range(fit_first, fit_last+1):meanx += xy[j, 0];meany += xy[j, 1]
    meanx /= fit_count;meany /= fit_count
    knots = np.empty(length, np.int64);costs = np.empty(length);noise = np.empty(length);used = 0
    for knot in range(max(0, first-pad), min(length-1, last+pad)+1):
        lo = knot-low_steps if kind == 0 else knot
        hi = knot if kind == 0 else knot+low_steps
        ml = knot if kind == 0 else knot-moving_steps
        mh = knot+moving_steps if kind == 0 else knot
        if lo < 0 or hi >= length or ml < 0 or mh >= length:continue
        if _norm(xy[hi,0]-xy[lo,0],xy[hi,1]-xy[lo,1])/(low_steps*dt) > low:continue
        if _norm(xy[mh,0]-xy[ml,0],xy[mh,1]-xy[ml,1])/(moving_steps*dt) < moving:continue
        good = True
        for j in range(lo, hi-sub+1):
            if _norm(xy[j+sub,0]-xy[j,0],xy[j+sub,1]-xy[j,1])/(sub*dt) > low:good = False;break
        if not good:continue
        pairs = np.empty((moving_steps+1)*moving_steps//2);at = 0
        for a in range(ml, mh+1):
            for b in range(a+1, mh+1):
                pairs[at] = _norm(xy[b,0]-xy[a,0],xy[b,1]-xy[a,1])/((b-a)*dt);at += 1
        if np.median(pairs) < moving:continue
        dx, dy = np.empty(low_steps), np.empty(low_steps);cx, cy = 0., 0.
        for j in range(lo, hi+1):cx += xy[j,0];cy += xy[j,1]
        cx /= low_steps+1;cy /= low_steps+1
        radius = 0.
        for j in range(lo, hi+1):radius = max(radius, _norm(xy[j,0]-cx,xy[j,1]-cy))
        for j in range(low_steps):dx[j] = xy[lo+j+1,0]-xy[lo+j,0];dy[j] = xy[lo+j+1,1]-xy[lo+j,1]
        medx, medy = np.median(dx), np.median(dy);residual = np.empty(low_steps)
        for j in range(low_steps):residual[j] = (dx[j]-medx)**2+(dy[j]-medy)**2
        variance = np.median(residual)/(4*math.log(2.))
        if radius > low*(low_steps*dt)+p[8]*math.sqrt(max(variance,0.)):continue
        basis = np.empty(fit_count);meanb = 0.
        for j in range(fit_count):
            value = (fit_first+j-knot)*dt;basis[j] = max(value,0.) if kind == 0 else min(value,0.);meanb += basis[j]
        meanb /= fit_count;denom, vx, vy = 0., 0., 0.
        for j in range(fit_count):
            centered = basis[j]-meanb;denom += centered*centered
            vx += centered*(xy[fit_first+j,0]-meanx);vy += centered*(xy[fit_first+j,1]-meany)
        if denom <= p[10]:continue
        vx /= denom;vy /= denom
        if _norm(vx,vy) < moving:continue
        centerx, centery = meanx-vx*meanb, meany-vy*meanb;sse = 0.
        for j in range(fit_count):sse += (xy[fit_first+j,0]-centerx-basis[j]*vx)**2+(xy[fit_first+j,1]-centery-basis[j]*vy)**2
        knots[used] = knot;costs[used] = sse;noise[used] = variance;used += 1
    if not used:return False, 0., 0., 0.
    best = 0
    for j in range(1, used):
        if costs[j] < costs[best]:best = j
    variance = max(noise[best], costs[best]/max(2*fit_count-4,1), p[10]);lower = length;upper = -1
    for j in range(used):
        if costs[j] <= costs[best]+p[9]*variance:lower = min(lower,knots[j]);upper = max(upper,knots[j])
    return True, (knots[best]-20)*dt, (lower-20)*dt-dt/2, (upper-20)*dt+dt/2


@njit
def _single(xy, horizon, p, turn_angle, reverse_angle, direction_speed, direction_support_steps, peak_tolerance, cluster_steps):
    length = len(xy);lag = int(round(1./p[0]));past = np.zeros(length);future = np.zeros(length);angle = np.full(length,np.nan)
    masks = np.zeros((3,length),np.bool_)
    for j in range(lag,length-lag):
        ax,ay = xy[j,0]-xy[j-lag,0],xy[j,1]-xy[j-lag,1]
        bx,by = xy[j+lag,0]-xy[j,0],xy[j+lag,1]-xy[j,1]
        na,nb = _norm(ax,ay),_norm(bx,by);past[j] = na/(lag*p[0]);future[j] = nb/(lag*p[0])
        if na > p[10] and nb > p[10]:angle[j] = math.acos(min(1.,max(-1.,(ax*bx+ay*by)/(na*nb))))*180/math.pi
        masks[0,j] = past[j] < p[1] and future[j] >= p[2]
        masks[1,j] = past[j] >= p[2] and future[j] < p[1]
        masks[2,j] = angle[j] >= turn_angle and past[j] >= direction_speed and future[j] >= direction_speed
    # Rows: kind, representative time, lower, upper. Rejected intervals censor both direction classes.
    events = np.empty((3*length,4));ne = 0;ambiguous = np.zeros(4,np.bool_)
    for kind in range(3):
        hits = np.flatnonzero(masks[kind]);a = 0
        while a < len(hits):
            b = a+1
            while b < len(hits) and hits[b]-hits[b-1] <= cluster_steps:b += 1
            first,last = hits[a],hits[b-1];supported = False;out_kind = kind;center,lower,upper = 0.,0.,0.
            if kind < 2:
                supported,center,lower,upper = _refine(xy, first,last,kind,p)
            elif last-first >= direction_support_steps:
                maximum = -1.
                for k in range(a,b):maximum = max(maximum,angle[hits[k]])
                sf,sl = -1,-1
                for k in range(a,b):
                    if angle[hits[k]] >= maximum-peak_tolerance:
                        if sf < 0:sf = hits[k]
                        sl = hits[k]
                chosen = sf;distance = 2*length
                for k in range(a,b):
                    j = hits[k]
                    if angle[j] >= maximum-peak_tolerance and abs(2*j-sf-sl) < distance:distance = abs(2*j-sf-sl);chosen = j
                center = (chosen-20)*p[0];lower = (sf-20)*p[0]-p[0]/2;upper = (sl-20)*p[0]+p[0]/2
                out_kind = 3 if maximum >= reverse_angle else 2;supported = True
            if supported:
                events[ne,0] = out_kind;events[ne,1] = center;events[ne,2] = lower;events[ne,3] = upper;ne += 1
            else:
                lower = (first-20-int(p[6]))*p[0];upper = (last-20+int(p[6]))*p[0]
                if upper > 0. and lower <= horizon:
                    ambiguous[kind] = True
                    if kind == 2:ambiguous[3] = True
            a = b
    present = np.zeros(4,np.bool_);onset = np.full((4,3),np.nan)
    for kind in range(4):
        indexes = np.flatnonzero(events[:ne,0] == kind)
        if not len(indexes):continue
        indexes = indexes[np.argsort(events[indexes,1])];a = 0
        while a < len(indexes):
            b = a+1;diameter = .3 if kind < 2 else 0.
            while b < len(indexes) and events[indexes[b],1]-events[indexes[a],1] <= diameter+1e-12:b += 1
            center = events[indexes[a+(b-a-1)//2],1];lower,upper = events[indexes[a],2],events[indexes[a],3]
            for j in range(a+1,b):lower = min(lower,events[indexes[j],2]);upper = max(upper,events[indexes[j],3])
            if upper > 0. and lower <= horizon:ambiguous[kind] = True
            if lower > 0. and upper <= horizon:
                if not present[kind] or center < onset[kind,0]:onset[kind,0] = center;onset[kind,1] = lower;onset[kind,2] = upper
                present[kind] = True
            a = b
    for k in range(4):
        if present[k]:ambiguous[k] = False
    return present,ambiguous,onset


@njit
def forecast_motion_batch(joined_xy, horizon, p, turn_angle, reverse_angle, direction_speed, direction_support_steps, peak_tolerance, cluster_steps):
    present = np.zeros((len(joined_xy),4),np.bool_);ambiguous = np.zeros_like(present);onset = np.full((len(joined_xy),4,3),np.nan)
    for i in range(len(joined_xy)):
        present[i],ambiguous[i],onset[i] = _single(joined_xy[i],horizon,p,turn_angle,reverse_angle,direction_speed,direction_support_steps,peak_tolerance,cluster_steps)
    return present,ambiguous,onset
