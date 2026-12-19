export type VisibleRelationChoice={id:string;label:string;relationId:string;renderId?:string;searchTerms:string};

export function matchingRelations(choices:readonly VisibleRelationChoice[],query:string){
  const words=query.trim().toLocaleLowerCase().split(/\s+/).filter(Boolean);
  return choices.filter(item=>{
    const terms=item.searchTerms.toLocaleLowerCase();
    return words.every(word=>terms.includes(word));
  });
}

/** A result group in the same scroll area as records. A filter narrows the
 * same search, so there is no second query or transient popup to coordinate. */
export function VisibleRelationFinder({matches,query,onChoose}:{
  matches:readonly VisibleRelationChoice[];
  query:string;
  onChoose:(choice:VisibleRelationChoice,trigger:HTMLButtonElement)=>void;
}){
  return <section className="visible-relation-content">
    {matches.length?<><h3 className="search-section-title">可见关系 · {matches.length}</h3>
      <ul aria-label="可见关系与分支">
        {matches.map(choice=><li key={choice.id}><button type="button"
          onClick={event=>onChoose(choice,event.currentTarget)}>{choice.label}</button></li>)}
      </ul></>:<div className="search-results-summary" role="status">
        {query.trim()?'找不到匹配的可见关系。':'当前视图没有可见关系。'}
      </div>}
  </section>;
}
