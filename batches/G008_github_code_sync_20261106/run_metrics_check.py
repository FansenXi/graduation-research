from pathlib import Path
import os, runpy, sys

root=Path('D:/Grad/轨迹博弈研究/batches/G008_github_code_sync_20261106')
project=root/'work/staging/PedestrianInteraction'
benchmark=project/'wayformer/research/pedestrian_interaction/benchmark'
script=benchmark/'validate_evaluation_metrics.py'
if not hasattr(os,'nice'):
    os.nice=lambda _: 0
sys.argv=[str(script),'--project',str(project),'--metrics-source',str(benchmark/'evaluation_metrics.py'),
          '--output',str(root/'records/pedestrian_metrics_check.json')]
runpy.run_path(str(script),run_name='__main__')
