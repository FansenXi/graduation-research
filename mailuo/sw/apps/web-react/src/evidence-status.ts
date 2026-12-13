import type {PresentationConfig} from './presentation';

const labels:Readonly<Record<string,string>>={
  source_claim:'据来源提出',candidate:'待核验',inference:'研究推断',contested:'存在争议',verified:'已核验',
  archival_metadata:'档案元数据',catalogued:'已编目',
};

/** A missing status is not a verdict. Preserve unknown values and the pack's own vocabulary. */
export function evidenceStatusLabel(status:unknown,presentation?:PresentationConfig){
  if(typeof status!=='string'||!status.trim())return;
  const custom=presentation?.evidencePolicy.statusLabels;
  if(custom&&Object.hasOwn(custom,status))return custom[status];
  return Object.hasOwn(labels,status)?labels[status]:status;
}
