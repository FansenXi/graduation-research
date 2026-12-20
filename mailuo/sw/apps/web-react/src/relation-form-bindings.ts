import type {RelationEntity} from '../../../packages/core-model/src/index.js';

type Roles=RelationEntity['roles'];
type Choices=Readonly<Record<string,string>>;

// A form cannot add the same person twice to one role. Its indexes change
// when an earlier person is removed. Only use indexes at the service boundary.
export function formBindings(roles:Roles,choices:Choices){
  const result:Record<string,string>={};
  for(const [role,ids] of Object.entries(roles))ids.forEach((id,index)=>{
    const display=choices[JSON.stringify([role,id])];
    if(display)result[JSON.stringify([role,index])]=display;
  });
  return result;
}

// The relationship found at submit time can have different role names and
// opposite direction. Transfer only unambiguous choices for the same person.
export function referenceBindingsFor(draft:Roles,choices:Choices,target:Roles){
  const picked=new Map<string,string|undefined>();
  for(const [role,ids] of Object.entries(draft))for(const id of ids){
    const display=choices[JSON.stringify([role,id])];
    picked.set(id,picked.has(id)&&picked.get(id)!==display?undefined:display);
  }
  const result:Record<string,string>={};
  for(const [role,ids] of Object.entries(target))ids.forEach((id,index)=>{
    const display=picked.get(id);
    if(display)result[JSON.stringify([role,index])]=display;
  });
  return result;
}
