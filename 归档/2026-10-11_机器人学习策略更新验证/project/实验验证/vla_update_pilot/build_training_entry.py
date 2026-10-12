"""Generate an auditable pilot adaptation of a checksum-pinned training entry."""
import argparse,ast,json
from pathlib import Path
from pilot_core import file_hash
from runtime import ROOT

def build():
    path=ROOT/'upstream/oft/vla-scripts/finetune.py'
    lock=json.loads((ROOT/'source_lock.json').read_text())
    expected=next(x['sha256'] for x in lock['files'] if x['path']=='vla-scripts/finetune.py')
    if file_hash(path)!=expected:raise ValueError('Upstream training source changed')
    code=path.read_text()
    def replace(old,new):
        nonlocal code
        if code.count(old)!=1:raise ValueError(f'Patch anchor is not unique: {old[:80]}')
        code=code.replace(old,new)
    replace('# Sane Defaults',
        'from pilot_data import (PilotDataset, validate_training, assert_zero_adapter, save_receipt, pilot_collator)\n'
        'PaddedCollatorForActionPrediction = pilot_collator(PaddedCollatorForActionPrediction)\n\n# Sane Defaults')
    replace('class FinetuneConfig:\n', 'class FinetuneConfig:\n'
        '    pilot_manifest: str = ""\n    pilot_component_step: int = 50000\n'
        '    pilot_replay_fraction: float = 0.25\n    pilot_seed: int = 1701\n'
        '    pilot_save_steps: str = "100,500"\n'
        '    pilot_prepare_only: bool = False\n    pilot_gate_report: str = ""\n'
        '    pilot_training_source: str = ""\n')
    replace('    if cfg.resume:\n        state_dict = load_checkpoint(module_name, cfg.vla_path, cfg.resume_step)\n        module.load_state_dict(state_dict)',
        '    state_dict = load_checkpoint(module_name, cfg.vla_path, cfg.pilot_component_step)\n'
        '    module.load_state_dict(state_dict, strict=True)')
    replace('    # Trim trailing forward slash',
        '    cfg.pilot_training_source = str(Path(__file__).resolve())\n'
        '    validate_training(cfg)\n\n    # Trim trailing forward slash')
    replace('    os.makedirs(run_dir, exist_ok=True)', '    os.makedirs(run_dir, exist_ok=False)')
    replace('        vla.print_trainable_parameters()',
        '        assert_zero_adapter(vla)\n        vla.print_trainable_parameters()')
    start=code.index('    train_dataset = RLDSDataset(')
    end=code.index('    if cfg.use_val_set:',start)
    code=code[:start]+'    train_dataset = PilotDataset(cfg, batch_transform)\n'+code[end:]
    zero='''    if cfg.pilot_prepare_only:
        save_training_checkpoint(cfg, run_dir, 0, vla, processor,
            proprio_projector, None, action_head, train_dataset, distributed_state)
        save_receipt(cfg, run_dir, 0, train_dataset)
        print("Saved zero-update checkpoint; compare it with the parent before training.")
        return

'''
    replace('    # Start training\n',zero+'    # Start training\n')
    # Run metrics and checkpointing only after a complete accumulation boundary.
    replace('            # Compute gradient step index\n            gradient_step_idx = batch_idx // cfg.grad_accumulation_steps',
       '            if (batch_idx + 1) % cfg.grad_accumulation_steps != 0:\n                continue\n'
       '            gradient_step_idx = (batch_idx + 1) // cfg.grad_accumulation_steps')
    replace('            if gradient_step_idx > 0 and log_step % cfg.save_freq == 0:',
       '            if log_step in {int(s) for s in cfg.pilot_save_steps.split(",")} or log_step == cfg.max_steps:')
    marker='''                    distributed_state=distributed_state,
                )

            # Test model on validation set'''
    replace(marker,'''                    distributed_state=distributed_state,
                )
                save_receipt(cfg, run_dir, log_step, train_dataset)

            # Test model on validation set''')
    ast.parse(code)
    return code

def main():
    p=argparse.ArgumentParser(description=__doc__);p.add_argument('--output',required=True);a=p.parse_args()
    with Path(a.output).open('x',encoding='utf-8') as f:f.write(build())
    print(a.output)

if __name__=='__main__':main()
