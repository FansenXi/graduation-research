import test from 'node:test';
import assert from 'node:assert/strict';
import {focusedRoleHub,focusedRoleGroups,previewRoleHub,visibleAuthoredBranches} from '../../apps/web-react/src/spatial/authored-edge-visibility.ts';

const branch=(id,display,target,partial=true)=>({renderId:id,relationId:'relation',endpointRenderIds:[display,target],...(partial?{partial:{missing:[]}}:{})});
test('partial relation visibility uses concrete endpoints scoped to each relation display',()=>{
  const zero=[];
  const one=[branch('one','display:A','node:A')];
  const twoRolesOneDisplay=[branch('writer','display:A','node:A'),branch('subject','display:A','node:A')];
  const sameRecordDifferentDisplays=[branch('writer','display:A','node:A'),branch('subject','display:A','node:A-copy')];
  const otherRelationDisplay=[branch('other','display:B','node:B')];
  assert.deepEqual(visibleAuthoredBranches(zero),[]);
  assert.deepEqual(visibleAuthoredBranches(one),[]);
  assert.deepEqual(visibleAuthoredBranches(twoRolesOneDisplay),[]);
  assert.deepEqual(visibleAuthoredBranches([...one,...otherRelationDisplay]),[]);
  assert.deepEqual(visibleAuthoredBranches(sameRecordDifferentDisplays),sameRecordDifferentDisplays);
  const complete=branch('complete','display:C','node:C',false);
  assert.deepEqual(visibleAuthoredBranches([complete]),[complete]);
});

test('focus reveals an unambiguous multi-party display, never all copies of the relation',()=>{
  const letter=['author','recipient','document','book','mentioned'].map(id=>branch(id,'main',id,false));
  const copy=letter.map(({renderId:id})=>branch('copy-'+id,'copy',id+'-copy',false));
  const pair=[branch('from','pair','document',false),branch('to','pair','book',false)];
  const edges=[...letter,...copy,...pair];
  const styles=new Map(edges.map(edge=>[edge.renderId,{opacity:.85,selectionRoleLabel:edge.renderId}]));
  assert.equal(focusedRoleHub(edges,'document',styles),'main');
  assert.equal(focusedRoleHub(edges,'document-copy',styles),'copy');
  assert.equal(focusedRoleHub(edges,'missing',styles),undefined);
  assert.equal(focusedRoleHub(pair,'document',styles),undefined);
  const ambiguous=[...edges,branch('copy-document','copy','document',false)];
  assert.equal(focusedRoleHub(ambiguous,'document',styles),undefined);
  assert.equal(focusedRoleHub(ambiguous.reverse(),'document',styles),undefined);
});

test('role preview ignores hidden spokes, duplicate participants and collapsed semantic bundles',()=>{
  const edges=[branch('from','hub','A'),branch('to','hub','B'),branch('also','hub','B'),branch('other','hub','C')];
  const styles=new Map(edges.map(edge=>[edge.renderId,{opacity:1,selectionRoleLabel:edge.renderId}]));
  assert.equal(focusedRoleHub(edges,'A',styles),'hub');
  styles.get('other').opacity=0;
  assert.equal(focusedRoleHub(edges,'A',styles),undefined);
  styles.set('other',{opacity:1});
  assert.equal(focusedRoleHub(edges,'A',styles),undefined);
});

test('a person receiving several letters shows roles for only the hovered display',()=>{
  const groups=['errata','volume-two'].flatMap(display=>['Newton','Halley',display+'-letter'].map(
    id=>branch(display+id,display,id,false)));
  const styles=new Map(groups.map(edge=>[edge.renderId,{opacity:.82,selectionRoleLabel:'同一角色'}]));
  const hubs=focusedRoleGroups(groups,'Halley',styles);
  assert.equal(hubs.size,2);
  assert.equal(previewRoleHub(hubs),undefined);
  assert.equal(previewRoleHub(hubs,'errata'),'errata');
  assert.equal(previewRoleHub(hubs,'volume-two'),'volume-two');
  assert.equal(previewRoleHub(hubs,'other'),undefined);
  assert.equal(previewRoleHub(focusedRoleGroups(groups,'errata-letter',styles)),'errata');
});
