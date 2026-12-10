/** User-facing role text shared by layout estimates and the editor. */
export function roleLabel(role:string,label?:string):string{
  if(typeof label==='string'&&label.trim())return label;
  if(role==='source')return '起点';
  if(role==='target')return '终点';
  if(role==='sender')return '发件人';
  if(role==='recipient')return '收件人';
  if(role==='author')return '作者';
  return role.startsWith('role.')?'未命名角色':role;
}
