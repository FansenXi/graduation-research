import './LiveStyleControls.css';

/** A value inherited unchanged needs only one line. A higher-priority
 * override still has to be visible while the author edits its source. */
export function StyleValueSource({override,inherited,effective,branch=false}:{
  override?:string;inherited:string;effective:string;branch?:boolean;
}){
  return <div className="style-value-source">
    {override!==undefined&&<span>本范围：{override}</span>}
    <span>继承：{inherited}</span>
    {effective!==inherited&&<span>{branch?'当前分支':'当前显示'}：{effective}</span>}
  </div>;
}

/** Live changes already belong to workspace history. Closing the panel
 * never rolls them back. Avoid claiming that unresolved inputs were saved. */
export function LiveStyleActions({busy,dirty,stale,error,outcomePending,canUndo,canRedo,onHistory,onClose}:{
  busy:boolean;dirty:boolean;stale:boolean;error:string;outcomePending?:boolean;
  canUndo?:boolean;canRedo?:boolean;onHistory?:(direction:'undo'|'redo')=>void;onClose:()=>void;
}){
  const locked=busy||stale||dirty;
  return <footer className="live-style-actions">
    {error&&<p role="alert">{error}</p>}
    <div>
      {onHistory&&<>
        <button type="button" className="zoom-chip" aria-label="撤销上一步" disabled={locked||!canUndo} onClick={()=>onHistory('undo')}>↶ 撤销</button>
        <button type="button" className="zoom-chip" aria-label="重做上一步" disabled={locked||!canRedo} onClick={()=>onHistory('redo')}>↷ 重做</button>
      </>}
      <button type="button" className="primary" disabled={busy} onClick={onClose}>
        {dirty||stale||outcomePending||error?'关闭':'完成'}
      </button>
    </div>
  </footer>;
}
