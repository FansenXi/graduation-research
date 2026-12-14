import * as THREE from 'three';

export interface FieldBuffers {
  capacity: number;
  geometry: THREE.InstancedBufferGeometry;
  material: THREE.ShaderMaterial;
  offsets: THREE.InstancedBufferAttribute;
  scales: THREE.InstancedBufferAttribute;
  colors: THREE.InstancedBufferAttribute;
  opacities: THREE.InstancedBufferAttribute;
  emphasis: THREE.InstancedBufferAttribute;
  levels: THREE.InstancedBufferAttribute;
  highlight: THREE.InstancedBufferAttribute;
}

const VERTEX_SHADER = `
  attribute vec3 aOffset;
  attribute float aScale;
  attribute vec3 aColor;
  attribute float aOpacity;
  attribute float aEmphasis;
  attribute float aSemanticLevel;
  attribute float aHighlight;
  uniform float uFocusDepth;
  varying vec3 vColor;
  varying float vOpacity;
  varying float vEmphasis;
  varying vec3 vNormalView;
  varying vec3 vViewDir;
  varying float vHighlight;
  void main(){
    // Keep a roughly constant screen size: nodes on the near macro plane must not balloon
    // when the camera dives to the deeper research layer.
    vec4 baseView = modelViewMatrix * vec4(aOffset, 1.0);
    float viewDepth = max(-baseView.z, .01);
    float perspectiveFactor = viewDepth / max(uFocusDepth, .01);
    vec3 transformed = position * (aScale * perspectiveFactor) + aOffset;
    vec4 mvPosition = modelViewMatrix * vec4(transformed, 1.0);
    vNormalView = normalize(normalMatrix * normal);
    vViewDir = normalize(-mvPosition.xyz);
    vColor = aColor;
    vOpacity = aOpacity;
    vEmphasis = aEmphasis;
    vHighlight = aHighlight;
    // Context nodes from a shallower layer can pass within ~2 units of the camera after a dive;
    // hide them instead of drawing screen-filling spheres.
    // Context nodes may pass near the camera after a dive; the active detail layer is what the user is
    // reading and must stay visible. aSemanticLevel>=2 identifies research records.
    float contextFade = smoothstep(3.4, 6.2, viewDepth);
    vOpacity *= mix(contextFade, 1.0, step(1.5, aSemanticLevel));
    if(aHighlight > 0.5) vOpacity = 1.0;
    gl_Position = projectionMatrix * mvPosition;
  }
`;

const FRAGMENT_SHADER = `
  varying vec3 vColor;
  varying float vOpacity;
  varying float vEmphasis;
  varying vec3 vNormalView;
  varying vec3 vViewDir;
  varying float vHighlight;
  void main(){
    float facing = abs(dot(normalize(vNormalView), normalize(vViewDir)));
    float rim = pow(1.0 - facing, 2.4);
    vec3 warm = vec3(0.835, 0.722, 0.494);
    vec3 base = vColor * (0.30 + 0.70 * facing);
    base += vColor * rim * 0.18;
    vec3 color = mix(base, warm, clamp(vEmphasis, 0.0, 1.0) * 0.55);
    color += warm * rim * (0.10 + 0.85 * vEmphasis);
    if(vHighlight > 0.5) color = vColor;
    float alpha = vOpacity;
    if (alpha < 0.008) discard;
    gl_FragColor = vec4(color, alpha);
  }
`;

export const makeField = (geometry: THREE.BufferGeometry, capacity: number, existing?: THREE.ShaderMaterial): FieldBuffers => {
  const space = new THREE.InstancedBufferGeometry();
  if (geometry.index) space.setIndex(geometry.index.clone());
  space.setAttribute('position', geometry.getAttribute('position').clone());
  space.setAttribute('normal', geometry.getAttribute('normal')!.clone());
  const attribute = (size: number) => {
    const value = new THREE.InstancedBufferAttribute(new Float32Array(capacity * size), size).setUsage(THREE.DynamicDrawUsage);
    // Three's initial bufferData uploads the whole array but retains pending
    // update ranges. Clear them after that upload as well as later uploads.
    value.onUpload(() => value.clearUpdateRanges());
    return value;
  };
  const offsets = attribute(3), scales = attribute(1), colors = attribute(3), opacities = attribute(1), emphasis = attribute(1), levels = attribute(1);
  space.setAttribute('aOffset', offsets);
  space.setAttribute('aScale', scales);
  space.setAttribute('aColor', colors);
  space.setAttribute('aOpacity', opacities);
  space.setAttribute('aEmphasis', emphasis);
  space.setAttribute('aSemanticLevel', levels);
  const highlight = attribute(1); space.setAttribute('aHighlight',highlight);
  space.instanceCount = 0;
  const material = existing ?? new THREE.ShaderMaterial({
    vertexShader: VERTEX_SHADER,
    fragmentShader: FRAGMENT_SHADER,
    transparent: true,
    uniforms: {uFocusDepth:{value:45}},
    // The depth-of-field pass needs geometry depth; transparent nodes still write it.
    depthWrite: true,
    depthTest: true,
  });
  return {capacity, geometry: space, material, offsets, scales, colors, opacities, emphasis, levels,highlight};
};

export const grow = (field: FieldBuffers, needed: number, geometry: THREE.BufferGeometry): FieldBuffers => {
  if (needed <= field.capacity) return field;
  const capacity = Math.max(needed, Math.ceil(field.capacity * 1.6));
  field.geometry.dispose();
  // Resizing instance attributes must leave the live mesh material and
  // its camera uniforms attached, even without another React commit.
  return makeField(geometry, capacity, field.material);
};
