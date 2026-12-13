import type {RelationEntity,RelationTypeDefinition} from '../../../packages/core-model/src/index.js';
import {fusionMeanings,type RelationChange} from './fusion-comparison';

interface Props {
  links:{relation:RelationEntity;change?:RelationChange}[];
  types:ReadonlyMap<string,RelationTypeDefinition>;
  before:(id:string)=>string;
  after:(id:string)=>string;
  sourceName:(id:string)=>string;
}

export function FusionRelations({links,types,before,after,sourceName}:Props){
  if(!links.length)return null;
  const rows=links.map(({relation,change})=>fusionMeanings(relation,types,change));
  const amount=rows.reduce((n,row)=>n+row.length,0);
  return <details className="fusion-links" open={amount<=4}>
    <summary>{links.length} 条关系 · {amount} 项语义</summary>
    {links.map(({relation},index)=><div key={relation.id} className="fusion-link">
      {rows[index].map(item=><section key={item.id} aria-label={item.name}>
        <h4>{item.name}</h4>
        <div>
          <p>{item.roles.map(role=>{
            const changed=role.before.length!==role.after.length||role.before.some((id,i)=>id!==role.after[i]);
            return <span className="fusion-role" key={role.role}>{role.label}{' '}
              {changed&&<>{role.before.map(before).join('、')} → </>}
              <strong>{role.after.map(after).join('、')||'未指定'}</strong>
            </span>;
          })}</p>
          {item.description&&item.description!==item.name&&<p>{item.description}</p>}
          {item.sources.length>0&&<p>来源　{item.sources.map(sourceName).join('、')}</p>}
        </div>
      </section>)}
    </div>)}
  </details>;
}
