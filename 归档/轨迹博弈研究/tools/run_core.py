"""Launcher-compatible script delegating to the registered shared CLI."""
from pathlib import Path
import sys
_root=Path(__file__).resolve().parent
sys.path.insert(0,str(_root if (_root/'trajectory_game').is_dir() else _root.parent/'src'))
from trajectory_game.cli import main

if __name__=='__main__':raise SystemExit(main())
