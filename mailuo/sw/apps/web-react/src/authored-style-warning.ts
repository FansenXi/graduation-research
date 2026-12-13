import type {AuthoredStyleIssue} from '../../../packages/view-engine/src/index.js';

/** Report saved style targets in the whole view. Unstyled cross-layer branches are not counted. */
export function authoredStyleDiagnostics(issues:readonly AuthoredStyleIssue[]){
  const affected=new Set<string>();
  let other=0;
  for(const issue of issues){
    if(issue.scope==='edge-branch'&&issue.reason==='target-invalid'&&
      issue.cause==='relation-display-layer-mismatch'&&issue.displayId&&issue.branchId){
      affected.add(JSON.stringify([issue.displayId,issue.branchId]));
    }else other++;
  }
  const warnings:string[]=[];
  if(affected.size)warnings.push(`跨层分支 · ${affected.size} 处样式未生效`);
  if(other)warnings.push(`${other} 项作者样式目标需要检查`);
  return {warning:warnings.join('；'),warningCount:affected.size+other};
}

export function authoredStyleWarning(issues:readonly AuthoredStyleIssue[]):string{
  return authoredStyleDiagnostics(issues).warning;
}
