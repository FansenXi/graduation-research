import {useState} from 'react';
import type {RelationEntity} from '../../../packages/core-model/src/index.js';

const issueTypes = {
  history: '历史数据或对象关系错误',
  context: '研究专题组织不合理',
  layout: '节点布局或跨层位置异常',
  navigation: '缩放、聚焦与动效异常',
};

interface InspectProps {
  recordId: string;
  name: string;
  relations: RelationEntity[];
  describeRelation: (relation: RelationEntity) => string;
  details: Record<string, unknown>;
  captureRuntime: () => unknown;
}

export function InspectPanel({recordId, name, relations, describeRelation, details, captureRuntime}: InspectProps) {
  const [issueType, setIssueType] = useState<keyof typeof issueTypes>('history');
  const [relationId, setRelationId] = useState('');
  const [steps, setSteps] = useState('');
  const [result, setResult] = useState<{title: string; body: string; json: string}>();
  const [captureStatus, setCaptureStatus] = useState('');

  async function captureScreenshot() {
    let stream: MediaStream | undefined;
    const video = document.createElement('video');
    video.muted = true;
    try {
      stream = await navigator.mediaDevices.getDisplayMedia({video: true, audio: false});
      video.srcObject = stream;
      await video.play();
      const image = document.createElement('canvas');
      image.width = video.videoWidth;
      image.height = video.videoHeight;
      const context = image.getContext('2d');
      if (!context || !image.width || !image.height) throw Error('无法读取共享画面');
      context.drawImage(video, 0, 0);
      const download = document.createElement('a');
      download.href = image.toDataURL('image/png');
      download.download = 'mailuo-inspect.png';
      download.click();
      setCaptureStatus('截图已下载，可拖入 GitHub 草稿。');
    } catch {
      setCaptureStatus('截图未保存，可使用浏览器截图并附到草稿。');
    } finally {
      video.pause();
      video.srcObject = null;
      stream?.getTracks().forEach(track => track.stop());
    }
  }

  const relation = relations.find(item => item.id === relationId);

  function generate() {
    const json = JSON.stringify({
      recordId, relationId: relation?.id, issueType, ...details,
      relation: relation && {typeId: relation.typeId, roles: relation.roles, status: describeRelation(relation)},
      runtime: captureRuntime(), reproduction: steps,
    }, null, 2);
    const title = '[脉络诊断] ' + issueTypes[issueType] + ' · ' + name;
    setResult({title, json, body: [
      '### 复现操作', steps || '请补充画布操作和实际结果。',
      '### 截图', '请附上当前画布截图。',
      '### 运行快照', '~~~json', json, '~~~',
    ].join('\n\n')});
  }

  return <div className="form">
    <dl>
      <dt>对象</dt><dd>{name}</dd>
      <dt>Record ID</dt><dd>{recordId}</dd>
      {Object.entries(details).map(([key, value]) => <div key={key}>
        <dt>{({context:'所属专题', anchors:'宏观锚点', projection:'当前投影', layout:'布局来源', relationStates:'关系状态', zoom:'缩放比例'} as Record<string,string>)[key] ?? key}</dt>
        <dd>{value === undefined ? '—' : typeof value === 'string' ? value : JSON.stringify(value)}</dd>
      </div>)}
    </dl>
    <label className="field">诊断对象<select value={relation?.id ?? ''} onChange={event => setRelationId(event.target.value)}>
      <option value="">当前节点</option>
      {relations.map(item => <option key={item.id} value={item.id}>{item.id} · {describeRelation(item)}</option>)}
    </select></label>
    <label className="field">问题类型<select value={issueType} onChange={event => setIssueType(event.target.value as keyof typeof issueTypes)}>
      {Object.entries(issueTypes).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
    </select></label>
    <label className="field">复现操作<textarea value={steps} onChange={event => setSteps(event.target.value)} rows={3}/></label>
    <button className="primary" onClick={generate}>生成诊断记录</button>
    {result && <>
      {typeof navigator.mediaDevices?.getDisplayMedia === 'function' && <button onClick={captureScreenshot}>截取选中的共享画面</button>}
      {captureStatus && <p role="status">{captureStatus}</p>}
      <label className="field">诊断 JSON<textarea readOnly value={result.json} rows={8}/></label>
      <a href={'https://github.com/FansenXi/graduation-research/issues/new?' + new URLSearchParams({title: result.title, body: result.body})} target="_blank" rel="noreferrer">打开 GitHub Issue 草稿</a>
    </>}
  </div>;
}
