export interface PluginDescriptor {id:string;apiVersion:1;capabilities:readonly string[];}
export interface Plugin<T> {descriptor:PluginDescriptor;impl:T;}
/** Explicitly installed, trusted plugins only. Domain packages may reference IDs but never execute code. */
export class PluginRegistry {
  private installed=new Map<string,Plugin<unknown>>();
  install<T>(plugin:Plugin<T>){
    const {id,apiVersion,capabilities}=plugin.descriptor;
    if(!/^[a-z][\w.-]+$/.test(id)||apiVersion!==1||!Array.isArray(capabilities)||!capabilities.every(x=>typeof x==='string'&&x.length>0))throw Error('invalid plugin descriptor');
    if(this.installed.has(id))throw Error(`duplicate plugin ${id}`);
    this.installed.set(id,plugin);
  }
  resolve<T>(id:string,capability:string):T{
    const plugin=this.installed.get(id);
    if(!plugin||!plugin.descriptor.capabilities.includes(capability))throw Error(`missing plugin capability ${id}/${capability}`);
    return plugin.impl as T;
  }
  list(){return [...this.installed.values()].map(p=>structuredClone(p.descriptor));}
}
