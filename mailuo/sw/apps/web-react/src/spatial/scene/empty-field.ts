/**
 * Keep the material and buffers alive across empty fields. The first scene
 * frame still visits the object so Three can initialise the same program as
 * before; subsequent empty frames can skip it entirely.
 */
export class EmptyField {
  private rendered=false;
  private count=0;

  update(object:{visible:boolean}|null,count:number):void{
    this.count=count;
    if(object)object.visible=count>0||!this.rendered;
  }

  afterRender(object:{visible:boolean}|null):void{
    this.rendered=true;
    if(object&&this.count===0)object.visible=false;
  }
}
