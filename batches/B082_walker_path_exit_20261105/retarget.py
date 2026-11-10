"""Match source directions using the CARLA rig's original bone offsets."""

import math

import numpy as np

ROOT = 'crl_root'
HIPS = 'crl_hips__C'
SPINE = 'crl_spine__C'
SPINE1 = 'crl_spine01__C'
NECK = 'crl_neck__C'
HEAD = 'crl_Head__C'


def xyz(point):
    return np.array([point.x, point.y, point.z])


def matrix(rotation):
    pitch, yaw, roll = np.deg2rad([rotation.pitch, rotation.yaw, rotation.roll])
    p, y, r = np.cos([pitch, yaw, roll])
    sp, sy, sr = np.sin([pitch, yaw, roll])
    return np.array([[p*y, y*sp*sr-sy*r, -y*sp*r-sy*sr],
                     [p*sy, sy*sp*sr+y*r, -sy*sp*r+y*sr],
                     [sp, -p*sr, p*r]])


def angles(m):
    return tuple(np.rad2deg([math.asin(np.clip(m[2,0],-1.,1.)),
                            math.atan2(m[1,0],m[0,0]), math.atan2(-m[2,1],m[2,2])]))


def unit(v):
    length = np.linalg.norm(v)
    if not np.isfinite(length) or length < 1e-7:
        raise ValueError(f'degenerate bone direction: {v}')
    return v / length


def basis(across, up):
    right = unit(across)
    forward = unit(np.cross(up, right))
    return np.stack((right, forward, np.cross(right, forward)), axis=1)


def align(old, new):
    a, b = unit(old), unit(new)
    cross = np.cross(a,b)
    cosine = np.clip(np.dot(a,b),-1.,1.)
    if cosine < -.99999:
        axis = unit(np.cross(a, np.eye(3)[np.argmin(abs(a))]))
        return 2*np.outer(axis,axis)-np.eye(3)
    x,y,z = cross
    skew = np.array([[0.,-z,y],[z,0.,-x],[-y,x,0.]])
    return np.eye(3)+skew+skew@skew/(1.+cosine)


class Retarget:
    def __init__(self, carla, walker):
        self.carla = carla
        walker.get_pose_from_animation()
        self.bones = {bone.name:bone for bone in walker.get_bones().bone_transforms}
        self.neutral = {name:matrix(bone.world.rotation) for name,bone in self.bones.items()}
        self.pos = {name:xyz(bone.world.location) for name,bone in self.bones.items()}
        self.actor = matrix(walker.get_transform().rotation)
        self.actor_xyz = xyz(walker.get_location())
        self.rotations = {name:matrix(bone.relative.rotation) for name,bone in self.bones.items()}
        self.parents = {name:self.neutral[name]@rotation.T for name,rotation in self.rotations.items()}

    def apply(self, walker, pose, *, anchor=None, shift=None, toe_bias=None, prior_offset=None,
              release=0., max_offset=.15):
        def vector(a,b):
            return self.pos[b]-self.pos[a]

        def source(a,b):
            return pose[b]-pose[a]

        transforms = []
        actor_delta = matrix(walker.get_transform().rotation)@self.actor.T
        world = {ROOT:actor_delta@self.neutral[ROOT]}
        positions = {ROOT:xyz(walker.get_location())+actor_delta@(self.pos[ROOT]-self.actor_xyz)}

        def parent_rotation(name, ancestor):
            return world[ancestor]@self.neutral[ancestor].T@self.parents[name]

        def set_rotation(name, ancestor, rotation):
            positions[name] = positions[ancestor]+world[ancestor]@self.neutral[ancestor].T@vector(ancestor,name)
            world[name] = rotation
            pitch, yaw, roll = angles(parent_rotation(name,ancestor).T@rotation)
            rel = self.bones[name].relative
            transforms.append((name,self.carla.Transform(rel.location,self.carla.Rotation(
                pitch=float(pitch),yaw=float(yaw),roll=float(roll)))))

        def follow(name,parent,child,src,src_child):
            natural = parent_rotation(name,parent)@self.rotations[name]
            local_vector = self.neutral[name].T@vector(name,child)
            desired = source(src,src_child)
            if min(np.linalg.norm(local_vector),np.linalg.norm(desired)) > 1e-6:
                natural = align(natural@local_vector,desired)@natural
            set_rotation(name,parent,natural)

        hip_frame = basis(source('LeftUpLeg','RightUpLeg'), source('Hips','Spine'))
        hip_ref = basis(vector('crl_thigh__L','crl_thigh__R'),vector(HIPS,SPINE))
        set_rotation(HIPS,ROOT,hip_frame@hip_ref.T@self.neutral[HIPS])
        follow(SPINE,HIPS,SPINE1,'Spine','Spine1')
        chest_frame = basis(source('LeftArm','RightArm'),
                            .5*(pose['LeftArm']+pose['RightArm'])-pose['Spine'])
        chest_ref = basis(vector('crl_arm__L','crl_arm__R'),
                          .5*(self.pos['crl_arm__L']+self.pos['crl_arm__R'])-self.pos[SPINE])
        set_rotation(SPINE1,SPINE,chest_frame@chest_ref.T@self.neutral[SPINE1])
        follow(NECK,SPINE1,HEAD,'Neck','Head')
        for side, letter in (('Left','L'),('Right','R')):
            thigh,leg,foot,toe = (f'crl_{key}__{letter}' for key in ('thigh','leg','foot','toe'))
            toe_end = f'crl_toeEnd__{letter}'
            follow(thigh,HIPS,leg,side+'UpLeg',side+'Leg')
            follow(leg,thigh,foot,side+'Leg',side+'Foot')
            follow(foot,leg,toe,side+'Foot',side+'ToeBase')
            follow(toe,foot,toe_end,side+'ToeBase',side+'ToeBase_end')
            arm,fore,hand = (f'crl_{key}__{letter}' for key in ('arm','foreArm','hand'))
            follow(arm,SPINE1,fore,side+'Arm',side+'ForeArm')
            follow(fore,arm,hand,side+'ForeArm',side+'Hand')
        toe, end = 'crl_toe__R', 'crl_toeEnd__R'
        planned = positions[toe]+world[toe]@self.neutral[toe].T@vector(toe,end)
        if shift is not None:
            planned += shift
        offset = np.zeros(3)
        if anchor is not None:
            offset[:2] = (anchor-planned-toe_bias)[:2]
            offset *= min(1.,max_offset/max(np.linalg.norm(offset),1e-9))
        elif prior_offset is not None:
            offset = prior_offset*release
        hip_key, hip_transform = transforms[0]
        hip_offset = xyz(hip_transform.location)+parent_rotation(HIPS,ROOT).T@offset
        transforms[0] = (hip_key,self.carla.Transform(self.carla.Location(*map(float,hip_offset)),
                                                     hip_transform.rotation))
        control = self.carla.WalkerBoneControlIn()
        control.bone_transforms = transforms
        walker.set_bones(control)
        return offset, planned
