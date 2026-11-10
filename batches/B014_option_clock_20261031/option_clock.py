"""Track an ego option's phase while alternatives remain available at each decision."""
import math


class OptionClock:
    def __init__(self, planning, physics_dt):
        self.mode = planning['option_clock_mode']
        if self.mode not in ['reset', 'preserve']:
            raise ValueError('Unknown option clock mode')
        if type(physics_dt) not in [int, float] or not math.isfinite(physics_dt) or physics_dt <= 0:
            raise ValueError('Positive physics timestep required')
        self.dt = physics_dt
        self.ratio = round(planning['dt_s'] / physics_dt)
        if self.ratio < 1 or abs(self.ratio * physics_dt - planning['dt_s']) > 1e-8:
            raise ValueError('Planning and physics clocks must align')
        self.profiles = {p['name']: p for p in planning['segment_profiles']}
        if len(self.profiles) != len(planning['segment_profiles']) or not self.profiles:
            raise ValueError('Unique option names required')
        self.allowed = set(self.profiles) | {'cruise', 'slow', 'wait', 'model_proposal'}
        self.active = None
        self.start_step = None
        self.last_step = None
        self.pending_step = None

    def begin(self, step):
        if type(step) is not int or step < 0 or self.pending_step is not None:
            raise ValueError('One begin per completed decision required')
        if self.last_step is not None and step - self.last_step != self.ratio:
            raise ValueError('Option decisions must follow the planner clock')
        self.pending_step = step
        age = 0. if self.active is None else (step - self.start_step) * self.dt
        preserved = self.mode == 'preserve' and self.active is not None
        return {'option_name': self.active if preserved else None,
                'option_elapsed_s': age if preserved else 0.}

    def commit(self, name, step):
        if step != self.pending_step or name not in self.allowed:
            raise ValueError('Selection must complete the current option decision')
        if name in self.profiles:
            if self.mode == 'reset' or name != self.active:
                self.start_step = step
            self.active = name
        else:
            self.active = None
            self.start_step = None
        self.last_step = step
        self.pending_step = None
        return self.snapshot(step)

    def snapshot(self, step):
        return {'mode': self.mode, 'active_option': self.active, 'start_step': self.start_step,
                'elapsed_s': 0. if self.active is None else (step - self.start_step) * self.dt,
                'promised_switch_time_s': None if self.active is None else
                self.start_step * self.dt + self.profiles[self.active]['switch_time_s']}
