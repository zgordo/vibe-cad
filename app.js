import * as THREE from 'three';
import { OrbitControls }  from 'three/addons/controls/OrbitControls.js';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import { STLLoader } from 'three/addons/loaders/STLLoader.js';

// ── STATE ─────────────────────────────────────────────────────────────────
const state = {
  shapes: [], wireframe: false,
  selectedIdx: -1,
  apiKey:  localStorage.getItem('vc_api_key')  || '',
  useAI:   localStorage.getItem('vc_use_ai')   === 'true',
  aiMode:  localStorage.getItem('vc_ai_mode')  || 'replace',
  model:   localStorage.getItem('vc_model')    || 'claude-sonnet-4-6',
  conversationHistory: [],
  claudeCode: null,
  undoStack: [],
  streaming: false,
  deepBuild: false,
  sessionTemplates: [],
};

// ── THREE.JS SETUP ────────────────────────────────────────────────────────
const canvas   = document.getElementById('three-canvas');
const viewport = document.getElementById('viewport');
const renderer = new THREE.WebGLRenderer({ canvas, antialias: true });
renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
renderer.setSize(viewport.clientWidth, viewport.clientHeight);
renderer.shadowMap.enabled = true;
renderer.shadowMap.type    = THREE.PCFSoftShadowMap;
renderer.toneMapping       = THREE.ACESFilmicToneMapping;
renderer.toneMappingExposure = 1.1;
renderer.outputColorSpace  = THREE.SRGBColorSpace;

const scene = new THREE.Scene();
scene.background = new THREE.Color(0x080812);
scene.fog = new THREE.FogExp2(0x080812, 0.0022);

const camera = new THREE.PerspectiveCamera(42, viewport.clientWidth / viewport.clientHeight, 0.1, 2000);
camera.position.set(90, 70, 90);

const pmrem = new THREE.PMREMGenerator(renderer);
scene.environment = pmrem.fromScene(new RoomEnvironment()).texture;
scene.environmentIntensity = 0.4;

const controls = new OrbitControls(camera, canvas);
controls.enableDamping = true; controls.dampingFactor = 0.06;
controls.minDistance = 5; controls.maxDistance = 800;

// Hemisphere: warm sky above, cool bounce from ground — fills recesses softly
scene.add(new THREE.HemisphereLight(0xd0d8ff, 0x404860, 1.4));

// Key light — softer directional sun with shadows
const sun = new THREE.DirectionalLight(0xfff4e0, 1.4);
sun.position.set(120, 180, 80); sun.castShadow = true;
sun.shadow.mapSize.set(2048, 2048);
sun.shadow.bias = -0.0005;
Object.assign(sun.shadow.camera, { near:1, far:800, left:-250, right:250, top:250, bottom:-250 });
scene.add(sun);

// Fill — opposite side, lifts shadow darkness without washing out
const fill = new THREE.DirectionalLight(0xb0c8ff, 0.9);
fill.position.set(-100, 80, -60); scene.add(fill);

// Rim — behind/below, separates edges from background
const rim = new THREE.DirectionalLight(0xffffff, 0.45);
rim.position.set(0, -60, -120); scene.add(rim);

scene.add(new THREE.GridHelper(300, 60, 0x1a1a3a, 0x111128));
const gnd = new THREE.Mesh(new THREE.PlaneGeometry(600,600), new THREE.MeshStandardMaterial({ color:0x06060f, roughness:1, metalness:0 }));
gnd.rotation.x = -Math.PI/2; gnd.receiveShadow = true; scene.add(gnd);

const group = new THREE.Group(); scene.add(group);
const cqGroup = new THREE.Group(); scene.add(cqGroup);
let cqMesh = null;
let cqMode = false;

// Hover bounding box outline (unit box scaled to match hovered shape)
const hoverBox = new THREE.LineSegments(
  new THREE.EdgesGeometry(new THREE.BoxGeometry(1,1,1)),
  new THREE.LineBasicMaterial({color:0x4adeaa, transparent:true, opacity:0.35, depthTest:false})
);
hoverBox.visible = false; hoverBox.renderOrder = 999;
scene.add(hoverBox);
let hoverIdx = -1, lastHoverTime = 0;

new ResizeObserver(() => {
  renderer.setSize(viewport.clientWidth, viewport.clientHeight);
  camera.aspect = viewport.clientWidth / viewport.clientHeight;
  camera.updateProjectionMatrix();
}).observe(viewport);

(function loop(){ requestAnimationFrame(loop); controls.update(); renderer.render(scene, camera); })();

// ── SHAPE BUILDERS ────────────────────────────────────────────────────────
const matStd = (c, m=0.25, r=0.45) =>
  new THREE.MeshStandardMaterial({ color: new THREE.Color(c), metalness: m, roughness: r, envMapIntensity: 1.2 });

function buildMesh(p) {
  const { type, params: q, color, metalness, roughness, hollow } = p;
  // Route special types
  if (type === 'spur-gear')      return buildGearMesh({...q, color});
  if (type === 'spring')         return buildSpringMesh({...q, color});
  if (type === 'hex-bolt')       return buildHexBoltMesh({...q, color});
  if (type === 'pcb-standoff')   return buildStandoffMesh({...q, color});
  if (type === 'l-bracket')      return buildLBracketMesh({...q, color});
  if (type === 'enclosure')      return buildEnclosureMesh({...q, color});
  if (type === 'polar-pattern')  return buildPatternMesh({...q, color});
  if (type === 'rect-pattern')   return buildRectPatternMesh({...q, color});
  if (type === 'scroll-housing') return buildScrollHousingMesh({...q, color});
  if (type === 'rect-duct')     return buildRectDuctMesh({...q, color});
  if (type === 'round-duct')    return buildRoundDuctMesh({...q, color});
  if (type === 'rect-to-round') return buildRectToRoundMesh({...q, color});
  if (type === 'damper')        return buildDamperMesh({...q, color});
  if (type === 'plenum')        return buildPlenumMesh({...q, color});
  if (type === 'axial-fan')     return buildAxialFanMesh({...q, color});

  let geo;
  switch (type) {
    case 'box':      geo = new THREE.BoxGeometry(q.x, q.z, q.y, 2,2,2); break;
    case 'sphere':   geo = new THREE.SphereGeometry(q.r, 64, 32); break;
    case 'cylinder': geo = new THREE.CylinderGeometry(q.r, q.r, q.h, 64); break;
    case 'cone':     geo = new THREE.CylinderGeometry(q.r2, q.r1, q.h, 64); break;
    case 'torus':    geo = new THREE.TorusGeometry(q.R, q.t, 32, 128); break;
    case 'wedge':    geo = buildWedgeGeo(q.x, q.y, q.z); break;
    default:         geo = new THREE.BoxGeometry(40, 20, 40);
  }
  const mat = matStd(color, metalness, roughness);
  if (hollow) { mat.transparent = true; mat.opacity = 0.72; mat.side = THREE.DoubleSide; }

  const mesh = new THREE.Mesh(geo, mat);
  const box3 = new THREE.Box3().setFromObject(mesh);
  mesh.position.y = -box3.min.y;
  mesh.castShadow = true; mesh.receiveShadow = true;

  if (p.hasHole && (type==='box'||type==='cylinder')) {
    const hr = Math.min(q.x??q.r??20, q.y??q.r??20) * 0.2;
    const hm = new THREE.Mesh(
      new THREE.CylinderGeometry(hr, hr, (q.z??q.h??30)+4, 32),
      new THREE.MeshStandardMaterial({ color:0x080812, roughness:1, metalness:0, side:THREE.BackSide })
    );
    hm.position.y = (q.z??q.h??30)/2; mesh.add(hm);
  }
  return mesh;
}

function buildWedgeGeo(x, y, z) {
  const s = new THREE.Shape();
  s.moveTo(0,0); s.lineTo(x,0); s.lineTo(0,y); s.closePath();
  return new THREE.ExtrudeGeometry(s, { depth:z, bevelEnabled:false });
}

function buildGearMesh({ teeth=20, module=2, thickness=5, color=0x888899 }={}) {
  const r=module*teeth/2, ra=r+module, rf=r-1.25*module, tw=Math.PI/teeth;
  const shape = new THREE.Shape();
  for (let i=0; i<teeth; i++) {
    const a = (i/teeth)*Math.PI*2;
    const pts = [
      [Math.cos(a-tw*1.5)*rf, Math.sin(a-tw*1.5)*rf],
      [Math.cos(a-tw*0.6)*ra, Math.sin(a-tw*0.6)*ra],
      [Math.cos(a)*ra,         Math.sin(a)*ra        ],
      [Math.cos(a+tw*0.6)*ra, Math.sin(a+tw*0.6)*ra],
      [Math.cos(a+tw*1.5)*rf, Math.sin(a+tw*1.5)*rf],
    ];
    if (i===0) shape.moveTo(pts[0][0], pts[0][1]);
    else shape.lineTo(pts[0][0], pts[0][1]);
    pts.slice(1).forEach(p => shape.lineTo(p[0], p[1]));
  }
  shape.closePath();
  const bore = new THREE.Path();
  bore.absarc(0, 0, Math.max(1, rf*0.3), 0, Math.PI*2, true);
  shape.holes.push(bore);
  const geo = new THREE.ExtrudeGeometry(shape, { depth:thickness, bevelEnabled:false });
  const mesh = new THREE.Mesh(geo, matStd(color, 0.7, 0.3));
  mesh.rotation.x = -Math.PI/2; mesh.position.y = thickness/2;
  mesh.castShadow = true; return mesh;
}

function buildSpringMesh({ turns=5, radius=10, wireR=1.5, height=40, color=0xaabbcc }={}) {
  const pts=[], segs=turns*40;
  for (let i=0; i<=segs; i++) {
    const t=i/segs, a=t*turns*Math.PI*2;
    pts.push(new THREE.Vector3(Math.cos(a)*radius, t*height, Math.sin(a)*radius));
  }
  const geo = new THREE.TubeGeometry(new THREE.CatmullRomCurve3(pts), segs, wireR, 10, false);
  const mesh = new THREE.Mesh(geo, matStd(color, 0.8, 0.2));
  mesh.castShadow = true; return mesh;
}

function buildHexBoltMesh({ headW=8, headH=4, shaftR=3.5, shaftL=20, color=0x888899 }={}) {
  const grp = new THREE.Group();
  const mk = () => matStd(color, 0.7, 0.2);
  // Hex head
  const hs = new THREE.Shape();
  for (let i=0; i<6; i++) {
    const a=(i/6)*Math.PI*2+Math.PI/6;
    if (i===0) hs.moveTo(Math.cos(a)*headW, Math.sin(a)*headW);
    else       hs.lineTo(Math.cos(a)*headW, Math.sin(a)*headW);
  }
  hs.closePath();
  const head = new THREE.Mesh(new THREE.ExtrudeGeometry(hs, { depth:headH, bevelEnabled:false }), mk());
  head.rotation.x = -Math.PI/2; grp.add(head);
  // Shaft
  const shaft = new THREE.Mesh(new THREE.CylinderGeometry(shaftR, shaftR, shaftL, 32), mk());
  shaft.position.y = -shaftL/2;
  shaft.castShadow = true; grp.add(shaft);
  grp.position.y = shaftL + headH;
  return grp;
}

function buildStandoffMesh({ od=6, height=10, id=2.5, color=0xd4b600 }={}) {
  const hs = new THREE.Shape();
  for (let i=0; i<6; i++) {
    const a=(i/6)*Math.PI*2+Math.PI/6;
    if (i===0) hs.moveTo(Math.cos(a)*od, Math.sin(a)*od);
    else       hs.lineTo(Math.cos(a)*od, Math.sin(a)*od);
  }
  hs.closePath();
  const bore = new THREE.Path(); bore.absarc(0,0,id/2,0,Math.PI*2,true);
  hs.holes.push(bore);
  const geo = new THREE.ExtrudeGeometry(hs, { depth:height, bevelEnabled:false });
  const mesh = new THREE.Mesh(geo, matStd(color, 0.9, 0.1));
  mesh.rotation.x = -Math.PI/2; mesh.position.y = height/2;
  mesh.castShadow = true; return mesh;
}

function buildLBracketMesh({ w=30, h=30, d=20, t=3, color=0x8899aa }={}) {
  const s = new THREE.Shape();
  s.moveTo(0,0); s.lineTo(w,0); s.lineTo(w,t);
  s.lineTo(t,t); s.lineTo(t,h); s.lineTo(0,h); s.closePath();
  const geo = new THREE.ExtrudeGeometry(s, { depth:d, bevelEnabled:false });
  const mesh = new THREE.Mesh(geo, matStd(color, 0.6, 0.3));
  mesh.rotation.x = -Math.PI/2; mesh.castShadow = true; return mesh;
}

function buildEnclosureMesh({ x=80, y=60, z=30, wall=3, color=0x4adeaa }={}) {
  const mat = matStd(color, 0.1, 0.5);
  mat.transparent = true; mat.opacity = 0.55; mat.side = THREE.DoubleSide;
  const mesh = new THREE.Mesh(new THREE.BoxGeometry(x, z, y), mat);
  mesh.position.y = z/2; mesh.castShadow = true; return mesh;
}

function buildPatternMesh({ count=4, radius=20, holeD=4, color=0x818cf8 }={}) {
  const grp = new THREE.Group();
  for (let i=0; i<count; i++) {
    const a=(i/count)*Math.PI*2;
    const m = new THREE.Mesh(
      new THREE.CylinderGeometry(holeD/2, holeD/2, 8, 16),
      matStd(color, 0.3, 0.5)
    );
    m.position.set(Math.cos(a)*radius, 4, Math.sin(a)*radius);
    grp.add(m);
  }
  return grp;
}

function buildRectPatternMesh({ xn=3, yn=2, xs=20, ys=20, holeD=4, color=0x818cf8 }={}) {
  const grp = new THREE.Group();
  const ox = (xn-1)*xs/2, oy = (yn-1)*ys/2;
  for (let i=0; i<xn; i++) for (let j=0; j<yn; j++) {
    const m = new THREE.Mesh(
      new THREE.CylinderGeometry(holeD/2, holeD/2, 8, 16),
      matStd(color, 0.3, 0.5)
    );
    m.position.set(i*xs-ox, 4, j*ys-oy);
    grp.add(m);
  }
  return grp;
}

function buildScrollHousingMesh({ impD=120, depth=80, outletW=80, outletH=65, inletSize=130, color=0x889aaa }={}) {
  const grp = new THREE.Group();
  const mat = (c=color, m=0.45, r=0.35) => matStd(c, m, r);
  const impR = impD / 2;
  const r0 = impR + 20;          // inner scroll radius
  const r1 = r0 + outletH * 0.8; // outer scroll radius

  // 1. Annular ring — housing body cross-section extruded along depth
  const ringShape = new THREE.Shape();
  ringShape.absarc(0, 0, r1, 0, Math.PI * 2, false);
  const bore = new THREE.Path();
  bore.absarc(0, 0, impR + 5, 0, Math.PI * 2, true);
  ringShape.holes.push(bore);
  const bodyGeo = new THREE.ExtrudeGeometry(ringShape, { depth, bevelEnabled: false });
  const body = new THREE.Mesh(bodyGeo, mat());
  body.rotation.x = -Math.PI / 2;
  body.position.y = 0;
  body.castShadow = true;
  grp.add(body);

  // 2. Volute spiral indicator — TubeGeometry along Archimedean spiral path
  const spiralPts = [];
  const nPts = 120;
  for (let i = 0; i <= nPts; i++) {
    const t = i / nPts;
    const angle = t * Math.PI * 2 * 0.92; // ~330° sweep before tangent to outlet
    const r = r0 + (r1 - r0) * t;
    // Sit on top face of housing so it's clearly visible
    spiralPts.push(new THREE.Vector3(Math.cos(angle) * r, depth + 3, Math.sin(angle) * r));
  }
  const spiralCurve = new THREE.CatmullRomCurve3(spiralPts);
  const spiralMesh = new THREE.Mesh(
    new THREE.TubeGeometry(spiralCurve, 120, 6, 10, false),
    matStd(0x4adeaa, 0.2, 0.6)
  );
  grp.add(spiralMesh);

  // 3. Discharge outlet box — tangent exit on +X side
  const outMat = mat();
  const outlet = new THREE.Mesh(new THREE.BoxGeometry(outletH, depth, outletW), outMat);
  outlet.position.set(r1 + outletH / 2, depth / 2, 0);
  outlet.castShadow = true;
  grp.add(outlet);

  // 4. Inlet flange — square plate on top face (axial inlet)
  const flange = new THREE.Mesh(new THREE.BoxGeometry(inletSize, 14, inletSize), mat());
  flange.position.set(0, depth + 7, 0);
  grp.add(flange);

  // 5. Base plate — spans housing + outlet, sits below y=0
  const bpW = r1 * 2 + outletH * 2 + 20;
  const bpD = r1 * 2 + 20;
  const bpH = 16;
  const bpXoff = outletH / 2; // offset center toward outlet side
  const bp = new THREE.Mesh(new THREE.BoxGeometry(bpW, bpH, bpD), mat(color, 0.4, 0.5));
  bp.position.set(bpXoff, -bpH / 2, 0);
  grp.add(bp);

  // 6. Four mounting feet — attached at base plate corners
  const fw = 50, fh = 20, fd = 50;
  const fX = bpW / 2 - 35;
  const fZ = bpD / 2 - 35;
  [[-1, -1], [1, -1], [1, 1], [-1, 1]].forEach(([sx, sz]) => {
    const foot = new THREE.Mesh(new THREE.BoxGeometry(fw, fh, fd), mat(color, 0.4, 0.5));
    foot.position.set(bpXoff + sx * fX, -bpH - fh / 2, sz * fZ);
    grp.add(foot);
    // Bolt hole indicator
    const boltHole = new THREE.Mesh(
      new THREE.CylinderGeometry(7, 7, fh + 2, 16),
      new THREE.MeshStandardMaterial({ color: 0x050510, roughness: 1 })
    );
    boltHole.position.copy(foot.position);
    grp.add(boltHole);
  });

  return grp;
}

// ── HVAC BUILDERS ─────────────────────────────────────────────────────────

function buildRectDuctMesh({ w=120, h=80, length=200, wall=1.5, color=0x8899aa }={}) {
  const grp = new THREE.Group();
  const mat = () => matStd(color, 0.55, 0.3);
  // Hollow duct profile via ExtrudeGeometry + inner hole
  const outer = new THREE.Shape();
  outer.moveTo(-w/2,-h/2); outer.lineTo(w/2,-h/2); outer.lineTo(w/2,h/2); outer.lineTo(-w/2,h/2); outer.closePath();
  const inner = new THREE.Path();
  inner.moveTo(-(w/2-wall),-(h/2-wall)); inner.lineTo((w/2-wall),-(h/2-wall));
  inner.lineTo((w/2-wall),(h/2-wall)); inner.lineTo(-(w/2-wall),(h/2-wall)); inner.closePath();
  outer.holes.push(inner);
  const body = new THREE.Mesh(new THREE.ExtrudeGeometry(outer,{depth:length,bevelEnabled:false}), mat());
  body.rotation.x = -Math.PI/2; body.castShadow = true;
  grp.add(body);
  // Flanged ends (slightly proud rings)
  const flangeW = wall*4, flangeT = wall*2.5;
  const fShape = new THREE.Shape();
  fShape.moveTo(-(w/2+flangeW),-(h/2+flangeW)); fShape.lineTo((w/2+flangeW),-(h/2+flangeW));
  fShape.lineTo((w/2+flangeW),(h/2+flangeW)); fShape.lineTo(-(w/2+flangeW),(h/2+flangeW)); fShape.closePath();
  const fHole = new THREE.Path();
  fHole.moveTo(-w/2+wall,-h/2+wall); fHole.lineTo(w/2-wall,-h/2+wall);
  fHole.lineTo(w/2-wall,h/2-wall); fHole.lineTo(-w/2+wall,h/2-wall); fHole.closePath();
  fShape.holes.push(fHole);
  [0, length].forEach(y => {
    const f = new THREE.Mesh(new THREE.ExtrudeGeometry(fShape,{depth:flangeT,bevelEnabled:false}), matStd(color,0.6,0.25));
    f.rotation.x = -Math.PI/2; f.position.y = y - flangeT/2;
    grp.add(f);
  });
  grp.position.y = h/2;
  return grp;
}

function buildRoundDuctMesh({ d=100, length=200, wall=1.5, color=0x8899aa }={}) {
  const grp = new THREE.Group();
  const r = d/2, ri = r - wall;
  const profile = new THREE.Shape();
  profile.absarc(0,0,r,0,Math.PI*2,false);
  const bore = new THREE.Path(); bore.absarc(0,0,ri,0,Math.PI*2,true);
  profile.holes.push(bore);
  const body = new THREE.Mesh(new THREE.ExtrudeGeometry(profile,{depth:length,bevelEnabled:false}), matStd(color,0.55,0.3));
  body.rotation.x = -Math.PI/2; body.castShadow = true;
  grp.add(body);
  // Flanges at each end
  const flangeW = wall*3;
  [0, length].forEach(y => {
    const fg = new THREE.Mesh(new THREE.RingGeometry(ri, r+flangeW, 48), matStd(color,0.6,0.25));
    fg.position.y = y; fg.rotation.x = -Math.PI/2;
    grp.add(fg);
  });
  return grp;
}

function buildRectToRoundMesh({ rw=120, rh=80, rd=100, length=100, color=0x8899aa }={}) {
  const segs = 32, steps = 12;
  // Generate points on rectangle perimeter (segs evenly distributed around 4 sides)
  const rectPts = [];
  const perSide = Math.floor(segs/4);
  for (let i=0; i<perSide; i++) rectPts.push([-rw/2 + rw*i/perSide, -rh/2]);
  for (let i=0; i<perSide; i++) rectPts.push([rw/2, -rh/2 + rh*i/perSide]);
  for (let i=0; i<perSide; i++) rectPts.push([rw/2 - rw*i/perSide, rh/2]);
  for (let i=0; i<perSide; i++) rectPts.push([-rw/2, rh/2 - rh*i/perSide]);
  const N = rectPts.length;
  // Circle points
  const circlePts = Array.from({length:N}, (_,i) => {
    const a = (i/N)*Math.PI*2;
    return [Math.cos(a)*rd/2, Math.sin(a)*rd/2];
  });

  const verts = []; const indices = [];
  for (let s=0; s<=steps; s++) {
    const t = s/steps;
    for (let i=0; i<N; i++) {
      verts.push(
        rectPts[i][0]*(1-t) + circlePts[i][0]*t,
        s*length/steps,
        rectPts[i][1]*(1-t) + circlePts[i][1]*t
      );
    }
  }
  for (let s=0; s<steps; s++) {
    for (let i=0; i<N; i++) {
      const a=s*N+i, b=s*N+(i+1)%N, c=(s+1)*N+(i+1)%N, d=(s+1)*N+i;
      indices.push(a,b,c, a,c,d);
    }
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(verts,3));
  geo.setIndex(indices); geo.computeVertexNormals();
  const mesh = new THREE.Mesh(geo, new THREE.MeshStandardMaterial({color:new THREE.Color(color),metalness:0.5,roughness:0.35,side:THREE.DoubleSide}));
  mesh.castShadow = true;
  return mesh;
}

function buildDamperMesh({ w=120, h=80, depth=20, blades=3, color=0x778899 }={}) {
  const grp = new THREE.Group();
  const t = 7, mat = () => matStd(color, 0.55, 0.3);
  // Frame: top, bottom, left, right bars
  [[w+t*2, t, depth, 0, h/2, 0],[w+t*2, t, depth, 0,-h/2,0],
   [t, h, depth,-w/2, 0, 0],[t, h, depth, w/2, 0, 0]].forEach(([gx,gy,gz,px,py,pz])=>{
    const m = new THREE.Mesh(new THREE.BoxGeometry(gx,gy,gz), mat());
    m.position.set(px,py,pz); m.castShadow=true; grp.add(m);
  });
  // Blades evenly spaced, slightly open (30° pitch)
  const bladeH = h / blades;
  for (let i=0; i<blades; i++) {
    const by = -h/2 + bladeH*(i+0.5);
    const blade = new THREE.Mesh(new THREE.BoxGeometry(w-2, 3, depth*0.85), matStd(color,0.4,0.45));
    blade.position.set(0, by, 0);
    blade.rotation.z = Math.PI/6;
    grp.add(blade);
    // Blade shaft indicator
    const shaft = new THREE.Mesh(new THREE.CylinderGeometry(2,2,w,8), matStd(0x334455,0.6,0.2));
    shaft.rotation.z = Math.PI/2; shaft.position.set(0,by,0);
    grp.add(shaft);
  }
  grp.position.y = h/2;
  return grp;
}

function buildPlenumMesh({ w=250, h=160, d=120, wall=2, color=0x99aaaa }={}) {
  const grp = new THREE.Group();
  const mat = () => { const m = matStd(color,0.3,0.5); m.side=THREE.DoubleSide; return m; };
  const W=w, H=h, D=d;
  // Build 6 panels: top (with inlet hole), bottom, front (with outlet), back, left, right
  // Top panel with circular inlet
  const top = new THREE.Shape();
  top.moveTo(-W/2,-D/2); top.lineTo(W/2,-D/2); top.lineTo(W/2,D/2); top.lineTo(-W/2,D/2); top.closePath();
  const inletR = Math.min(W,D)*0.18;
  const inlet = new THREE.Path(); inlet.absarc(0,0,inletR,0,Math.PI*2,true);
  top.holes.push(inlet);
  const topM = new THREE.Mesh(new THREE.ExtrudeGeometry(top,{depth:wall,bevelEnabled:false}), mat());
  topM.rotation.x = -Math.PI/2; topM.position.y = H; grp.add(topM);
  // Bottom solid
  const btmM = new THREE.Mesh(new THREE.BoxGeometry(W,wall,D), mat());
  btmM.position.y = wall/2; grp.add(btmM);
  // Front face with two rectangular outlet holes
  const front = new THREE.Shape();
  front.moveTo(-W/2,-H/2); front.lineTo(W/2,-H/2); front.lineTo(W/2,H/2); front.lineTo(-W/2,H/2); front.closePath();
  const outW = W*0.28, outH = H*0.45;
  [-W*0.25, W*0.25].forEach(ox => {
    const oh = new THREE.Path();
    oh.moveTo(ox-outW/2,-outH/2); oh.lineTo(ox+outW/2,-outH/2); oh.lineTo(ox+outW/2,outH/2); oh.lineTo(ox-outW/2,outH/2); oh.closePath();
    front.holes.push(oh);
  });
  const frontM = new THREE.Mesh(new THREE.ExtrudeGeometry(front,{depth:wall,bevelEnabled:false}), mat());
  frontM.rotation.y = Math.PI/2; frontM.position.set(-W/2, H/2, 0); grp.add(frontM);
  // Back face solid
  const backM = new THREE.Mesh(new THREE.BoxGeometry(wall,H,D), mat());
  backM.position.set(W/2, H/2, 0); grp.add(backM);
  // Left + right side panels
  [[-D/2, -W/2],[D/2, W/2]].forEach(([pz,sign]) => {
    const s = new THREE.Mesh(new THREE.BoxGeometry(W,H,wall), mat());
    s.position.set(0, H/2, pz); grp.add(s);
  });
  // Inlet ring highlight
  const inletRing = new THREE.Mesh(new THREE.RingGeometry(inletR, inletR+wall*3, 32), matStd(0x4adeaa,0.3,0.5));
  inletRing.rotation.x = -Math.PI/2; inletRing.position.y = H+wall+0.5;
  grp.add(inletRing);
  return grp;
}

function buildAxialFanMesh({ d=120, blades=4, hubD=30, depth=20, color=0x667799 }={}) {
  const grp = new THREE.Group();
  const r = d/2, hr = hubD/2;
  // Hub cylinder
  const hub = new THREE.Mesh(new THREE.CylinderGeometry(hr,hr,depth,32), matStd(color,0.7,0.2));
  hub.position.y = depth/2; grp.add(hub);
  // Blade ring (shroud)
  const shroud = new THREE.Mesh(new THREE.TorusGeometry(r, depth*0.06, 12, 64), matStd(color,0.5,0.35));
  shroud.rotation.x = Math.PI/2; shroud.position.y = depth/2; grp.add(shroud);
  // Blades using extruded airfoil trapezoid
  const chord = r - hr - 4;
  const bladeThk = Math.max(3, depth*0.15);
  for (let i=0; i<blades; i++) {
    const angle = (i/blades)*Math.PI*2;
    const bs = new THREE.Shape();
    bs.moveTo(0,0); bs.lineTo(chord,-bladeThk*0.4); bs.lineTo(chord,bladeThk*0.6); bs.lineTo(0,bladeThk); bs.closePath();
    const blade = new THREE.Mesh(new THREE.ExtrudeGeometry(bs,{depth:bladeThk*0.6,bevelEnabled:false}), matStd(color,0.6,0.3));
    blade.rotation.y = angle;
    blade.rotation.z = Math.PI/9; // pitch
    blade.position.set(Math.cos(angle)*(hr+2), depth/2, Math.sin(angle)*(hr+2));
    blade.castShadow = true; grp.add(blade);
  }
  // Nose cone
  const nose = new THREE.Mesh(new THREE.CylinderGeometry(0,hr*0.8,depth*0.5,16), matStd(color,0.7,0.2));
  nose.position.y = depth+depth*0.25; grp.add(nose);
  return grp;
}

// ── TEMPLATES ─────────────────────────────────────────────────────────────
const TEMPLATES = [
  { id:'spur-gear', name:'Spur Gear', icon:'⚙', desc:'Parametric spur gear',
    params:{ teeth:20, module:2, thickness:5 },
    build(p){ return { mesh:buildGearMesh(p), cqCode:gearCQ(p) }; } },
  { id:'spring', name:'Spring', icon:'〰', desc:'Helical coil spring',
    params:{ turns:5, radius:10, wireR:1.5, height:40 },
    build(p){ return { mesh:buildSpringMesh(p), cqCode:springCQ(p) }; } },
  { id:'hex-bolt', name:'Hex Bolt', icon:'🔩', desc:'Hex head bolt',
    params:{ headW:8, headH:4, shaftR:3.5, shaftL:20 },
    build(p){ return { mesh:buildHexBoltMesh(p), cqCode:boltCQ(p) }; } },
  { id:'pcb-standoff', name:'Standoff', icon:'📏', desc:'PCB hex standoff',
    params:{ od:6, height:10, id:2.5 },
    build(p){ return { mesh:buildStandoffMesh(p), cqCode:standoffCQ(p) }; } },
  { id:'l-bracket', name:'L-Bracket', icon:'⌐', desc:'Right-angle bracket',
    params:{ w:30, h:30, d:20, t:3 },
    build(p){ return { mesh:buildLBracketMesh(p), cqCode:lBracketCQ(p) }; } },
  { id:'enclosure', name:'Enclosure', icon:'⬜', desc:'Hollow box enclosure',
    params:{ x:80, y:60, z:30, wall:3 },
    build(p){ return { mesh:buildEnclosureMesh(p), cqCode:enclosureCQ(p) }; } },
  { id:'polar-pattern', name:'Bolt Circle', icon:'⊕', desc:'Circular hole pattern',
    params:{ count:4, radius:20, holeD:4 },
    build(p){ return { mesh:buildPatternMesh(p), cqCode:polarCQ(p) }; } },
  { id:'scroll-housing', name:'Scroll Housing', icon:'🌀', desc:'Centrifugal fan scroll housing with volute',
    params:{ impD:120, depth:80, outletW:80, outletH:65, inletSize:130 },
    build(p){ return { mesh:buildScrollHousingMesh(p), cqCode:scrollHousingCQ(p) }; } },
  { id:'rect-duct', name:'Rect Duct', icon:'▬', desc:'Rectangular HVAC duct with flanges',
    params:{ w:120, h:80, length:200, wall:1.5 },
    build(p){ return { mesh:buildRectDuctMesh(p), cqCode:rectDuctCQ(p) }; } },
  { id:'round-duct', name:'Round Duct', icon:'◯', desc:'Round HVAC duct with flanges',
    params:{ d:100, length:200, wall:1.5 },
    build(p){ return { mesh:buildRoundDuctMesh(p), cqCode:roundDuctCQ(p) }; } },
  { id:'rect-to-round', name:'Rect→Round', icon:'⬡', desc:'Rectangular to round transition',
    params:{ rw:120, rh:80, rd:100, length:100 },
    build(p){ return { mesh:buildRectToRoundMesh(p), cqCode:rectToRoundCQ(p) }; } },
  { id:'damper', name:'Damper', icon:'≡', desc:'Volume control damper with blades',
    params:{ w:120, h:80, depth:20, blades:3 },
    build(p){ return { mesh:buildDamperMesh(p), cqCode:damperCQ(p) }; } },
  { id:'plenum', name:'Plenum Box', icon:'⬚', desc:'Air distribution plenum box',
    params:{ w:250, h:160, d:120, wall:2 },
    build(p){ return { mesh:buildPlenumMesh(p), cqCode:plenumCQ(p) }; } },
  { id:'axial-fan', name:'Axial Fan', icon:'✳', desc:'Axial flow fan with blades',
    params:{ d:120, blades:4, hubD:30, depth:20 },
    build(p){ return { mesh:buildAxialFanMesh(p), cqCode:axialFanCQ(p) }; } },
];

// CadQuery code for templates
function gearCQ({teeth=20,module=2,thickness=5}={}){
  return `import cadquery as cq, math

def spur_gear(teeth=${teeth}, module=${module}, thickness=${thickness}):
    r, ra, rf = module*teeth/2, module*teeth/2+module, module*teeth/2-1.25*module
    tw = math.pi / teeth
    pts = []
    for i in range(teeth):
        a = (i/teeth)*2*math.pi
        pts += [(math.cos(a-tw*1.5)*rf, math.sin(a-tw*1.5)*rf),
                (math.cos(a-tw*0.6)*ra, math.sin(a-tw*0.6)*ra),
                (math.cos(a)*ra,         math.sin(a)*ra        ),
                (math.cos(a+tw*0.6)*ra, math.sin(a+tw*0.6)*ra),
                (math.cos(a+tw*1.5)*rf, math.sin(a+tw*1.5)*rf)]
    return (cq.Workplane("XY").polyline(pts).close()
              .extrude(thickness)
              .faces(">Z").workplane()
              .circle(rf*0.3).cutThruAll())

result = spur_gear()
show_object(result)`;
}
function springCQ({turns=5,radius=10,wireR=1.5,height=40}={}){
  return `import cadquery as cq, math

turns, radius, wire_r, height = ${turns}, ${radius}, ${wireR}, ${height}
pts = [cq.Vector(radius*math.cos(t*turns*2*math.pi), t*height, radius*math.sin(t*turns*2*math.pi))
       for t in [i/200 for i in range(201)]]
path = cq.Wire.assembleEdges([cq.Edge.makeSpline(pts)])
result = (cq.Workplane("YZ")
           .center(radius, 0)
           .circle(wire_r)
           .sweep(cq.Workplane().newObject([path])))
show_object(result)`;
}
function boltCQ({headW=8,headH=4,shaftR=3.5,shaftL=20}={}){
  return `import cadquery as cq

head = (cq.Workplane("XY").polygon(6, ${headW}).extrude(${headH}))
shaft = (cq.Workplane("XY").workplane(offset=-${shaftL})
           .circle(${shaftR}).extrude(${shaftL}))
result = head.union(shaft)
show_object(result)`;
}
function standoffCQ({od=6,height=10,id=2.5}={}){
  return `import cadquery as cq

result = (cq.Workplane("XY")
    .polygon(6, ${od})
    .extrude(${height})
    .faces(">Z").workplane()
    .circle(${id/2}).cutThruAll())
show_object(result)`;
}
function lBracketCQ({w=30,h=30,d=20,t=3}={}){
  return `import cadquery as cq

pts = [(0,0),(${w},0),(${w},${t}),(${t},${t}),(${t},${h}),(0,${h})]
result = (cq.Workplane("XY").polyline(pts).close().extrude(${d}))
show_object(result)`;
}
function enclosureCQ({x=80,y=60,z=30,wall=3}={}){
  return `import cadquery as cq

result = (cq.Workplane("XY")
    .box(${x}, ${y}, ${z})
    .shell(-${wall}))
show_object(result)`;
}
function polarCQ({count=4,radius=20,holeD=4}={}){
  return `import cadquery as cq

# Apply to an existing base shape:
base = cq.Workplane("XY").box(60, 60, 10)
result = (base
    .faces(">Z").workplane()
    .polarArray(${radius}, 0, 360, ${count})
    .hole(${holeD}))
show_object(result)`;
}

function scrollHousingCQ({ impD=120, depth=80, outletW=80, outletH=65, inletSize=130 }={}) {
  return `import cadquery as cq, math

# Centrifugal fan scroll housing (volute)
imp_d, depth = ${impD}, ${depth}
outlet_w, outlet_h, inlet_size = ${outletW}, ${outletH}, ${inletSize}
imp_r = imp_d / 2
r0 = imp_r + 20      # inner volute radius
r1 = r0 + outlet_h * 0.8  # outer volute radius

# --- Annular housing body ---
housing_ring = (cq.Workplane("XY")
    .circle(r1).extrude(depth)
    .faces(">Z").workplane()
    .circle(imp_r + 5).cutThruAll())

# --- Discharge outlet box (tangent exit) ---
outlet_box = (cq.Workplane("XY")
    .center(r1 + outlet_h / 2, 0)
    .box(outlet_h, outlet_w, depth))

housing = housing_ring.union(outlet_box)

# --- Inlet flange (axial, top face) ---
flange = (cq.Workplane("XY")
    .center(0, 0)
    .workplane(offset=depth)
    .rect(inlet_size, inlet_size).extrude(14))

housing = housing.union(flange)

# --- Base plate ---
bp_w = r1 * 2 + outlet_h * 2 + 20
bp_d = r1 * 2 + 20
base_plate = (cq.Workplane("XY")
    .center(outlet_h / 2, 0)
    .workplane(offset=-16)
    .box(bp_w, bp_d, 16))

housing = housing.union(base_plate)

# --- Mounting feet with bolt holes ---
fw, fh, fd = 50, 20, 50
foot_offsets = [
    (bp_w/2 - 35,  bp_d/2 - 35),
    (bp_w/2 - 35, -(bp_d/2 - 35)),
    (-(bp_w/2 - 35), bp_d/2 - 35),
    (-(bp_w/2 - 35), -(bp_d/2 - 35)),
]
for fx, fz in foot_offsets:
    foot = (cq.Workplane("XY")
        .center(outlet_h / 2 + fx, fz)
        .workplane(offset=-16 - fh)
        .box(fw, fd, fh)
        .faces(">Z").workplane()
        .circle(7).cutThruAll())
    housing = housing.union(foot)

show_object(housing)`;
}

function rectDuctCQ({ w=120, h=80, length=200, wall=1.5 }={}) {
  return `import cadquery as cq

# Rectangular duct with flanged ends (wall=${wall}mm)
w, h, L, wall = ${w}, ${h}, ${length}, ${wall}
duct = (cq.Workplane("XY")
    .rect(w, h).extrude(L)
    .faces(">Z or <Z").shell(-wall))
# Flanges at each end
flange_w = wall * 4
flange = (cq.Workplane("XY").workplane(offset=-wall*2.5/2)
    .rect(w + flange_w*2, h + flange_w*2).extrude(wall*2.5)
    .faces(">Z").workplane().rect(w - wall, h - wall).cutThruAll())
result = duct.union(flange).union(flange.translate([0, 0, L]))
show_object(result)`;
}

function roundDuctCQ({ d=100, length=200, wall=1.5 }={}) {
  return `import cadquery as cq

# Round duct with flanged ends (dia=${d}mm, wall=${wall}mm)
r, L, wall = ${d/2}, ${length}, ${wall}
duct = (cq.Workplane("XY")
    .circle(r).extrude(L)
    .faces(">Z or <Z").shell(-wall))
# Flanges
flange = (cq.Workplane("XY").workplane(offset=-wall*1.5)
    .circle(r + wall*3).extrude(wall*3)
    .faces(">Z").workplane().circle(r - wall).cutThruAll())
result = duct.union(flange).union(flange.translate([0, 0, L]))
show_object(result)`;
}

function rectToRoundCQ({ rw=120, rh=80, rd=100, length=100 }={}) {
  return `import cadquery as cq

rect_wire = (cq.Workplane("XY").rect(${rw}, ${rh}).wire())
circle_wire = (cq.Workplane("XY").workplane(offset=${length}).circle(${rd/2}).wire())
result = (cq.Workplane("XY").add(cq.Solid.makeLoft([rect_wire.val(), circle_wire.val()])))
show_object(result)`;
}

function damperCQ({ w=120, h=80, depth=20, blades=3 }={}) {
  return `import cadquery as cq, math

# Volume control damper (${w}x${h}mm, ${blades} blades)
w, h, depth, n_blades = ${w}, ${h}, ${depth}, ${blades}
t = 7  # frame bar thickness
# Frame
top  = cq.Workplane("XY").center(0,  h/2).box(w+t*2, t, depth)
bot  = cq.Workplane("XY").center(0, -h/2).box(w+t*2, t, depth)
left = cq.Workplane("XY").center(-w/2, 0).box(t, h, depth)
rght = cq.Workplane("XY").center( w/2, 0).box(t, h, depth)
frame = top.union(bot).union(left).union(rght)
# Blades at 30° open position
blade_h = h / n_blades
blades_cq = None
for i in range(n_blades):
    by = -h/2 + blade_h*(i+0.5)
    b = (cq.Workplane("XY").center(0, by)
         .box(w-2, 3, depth*0.85)
         .rotate((0,0,0),(0,0,1), 30))
    blades_cq = b if blades_cq is None else blades_cq.union(b)
result = frame.union(blades_cq)
show_object(result)`;
}

function plenumCQ({ w=250, h=160, d=120, wall=2 }={}) {
  return `import cadquery as cq, math

# Air distribution plenum box (${w}x${h}x${d}mm)
w, h, depth, wall = ${w}, ${h}, ${d}, ${wall}
inlet_r = min(w, depth) * 0.18
outlet_w, outlet_h = w * 0.28, h * 0.45
# Hollow box shell
result = (cq.Workplane("XY").box(w, h, depth)
    .shell(-wall))
# Axial inlet on top face
result = (result.faces(">Y").workplane()
    .circle(inlet_r).cutThruAll())
# Two rectangular outlets on front face
for ox in [-w*0.25, w*0.25]:
    result = (result.faces("<Z").workplane()
        .center(ox, 0).rect(outlet_w, outlet_h).cutThruAll())
show_object(result)`;
}

function axialFanCQ({ d=120, blades=4, hubD=30, depth=20 }={}) {
  return `import cadquery as cq, math

# Axial flow fan (dia=${d}mm, ${blades} blades)
r, hub_r, n_blades = ${d/2}, ${hubD/2}, ${blades}
depth = ${depth}
chord = r - hub_r - 4
# Hub
hub = cq.Workplane("XY").circle(hub_r).extrude(depth)
# Shroud ring (annular band at blade tip)
t = depth * 0.06
shroud = (cq.Workplane("XY").workplane(offset=depth*0.35)
    .circle(r + t).extrude(depth*0.3)
    .faces(">Z").workplane().circle(r - t).cutThruAll())
# Blades
blade_pts = [(0,0),(chord,-2),(chord,4),(0,5)]
blades_cq = None
for i in range(n_blades):
    angle = (i / n_blades) * 360
    b = (cq.Workplane("XY").center(hub_r+2, 0)
         .polyline(blade_pts).close().extrude(depth*0.6)
         .rotate((0,0,0),(0,0,1), angle))
    blades_cq = b if blades_cq is None else blades_cq.union(b)
result = hub.union(shroud).union(blades_cq)
show_object(result)`;
}

// ── NLP PARSER ────────────────────────────────────────────────────────────
const SHAPE_RE = [
  { re:/\b(box|cube|block|rect(angular)?|square|brick)\b/i,              type:'box'      },
  { re:/\b(sphere|ball|globe|orb)\b/i,                                   type:'sphere'   },
  { re:/\b(cylinder|cylindrical|tube|pipe|rod|shaft|pillar|column)\b/i, type:'cylinder' },
  { re:/\b(cone|conical|tapered|pyramid|frustum)\b/i,                   type:'cone'     },
  { re:/\b(torus|donut|doughnut|ring|washer|annulus)\b/i,               type:'torus'    },
  { re:/\b(wedge|ramp|prism)\b/i,                                        type:'wedge'    },
  { re:/\b(gear|cog)\b/i,                                                type:'spur-gear'},
  { re:/\b(spring|coil|helix)\b/i,                                       type:'spring'   },
  { re:/\b(bolt|screw|fastener)\b/i,                                     type:'hex-bolt' },
  { re:/\b(standoff|spacer)\b/i,                                         type:'pcb-standoff'},
  { re:/\b(bracket|angle)\b/i,                                           type:'l-bracket'},
  { re:/\b(enclosure|housing|case|box.with.wall)\b/i,                   type:'enclosure'},
];

const COLOR_MAP = {
  red:0xe74c3c,crimson:0xdc143c,orange:0xe67e22,yellow:0xf1c40f,gold:0xffd700,
  green:0x2ecc71,lime:0x39ff14,emerald:0x50c878,
  blue:0x3498db,navy:0x001f5b,azure:0x007fff,cyan:0x00bcd4,
  purple:0x9b59b6,violet:0xee82ee,magenta:0xff00ff,pink:0xff69b4,
  white:0xf0f0f0,black:0x1a1a2a,gray:0x95a5a6,grey:0x95a5a6,
  silver:0xc0c0c0,metal:0x8899aa,steel:0x708090,iron:0x7b7b7b,
  aluminum:0xd3d3d3,aluminium:0xd3d3d3,copper:0xb87333,bronze:0xcd7f32,
  brass:0xd4aa40,titanium:0x878681,wood:0x8b6914,wooden:0x8b6914,
};
const ACCENTS=[0x4adeaa,0x818cf8,0x60a5fa,0xf472b6,0xfbbf24,0xf87171,0x34d399];
let accentIdx=0;

function nums(t){ return (t.match(/\d+\.?\d*/g)||[]).map(Number).filter(n=>n>0); }
function namedNum(low,ns,keys){
  for(const k of keys){
    const m=low.match(new RegExp(`\\b${k}\\s*[=:]?\\s*(\\d+\\.?\\d*)`, 'i'));
    if(m) return +m[1];
  }
  return null;
}

function parse(text) {
  const low = text.toLowerCase();
  const n   = nums(text);

  // Polar pattern: "4 holes in a 20mm bolt circle"
  const polarMatch = low.match(/(\d+)\s*holes?\s+(?:in\s+a?\s*)?(?:bolt\s+)?circle\s*(?:radius\s*)?(\d+)|polar\s+array\s+(\d+)\s+radius\s+(\d+)/);
  if (polarMatch) {
    const count  = +(polarMatch[1]||polarMatch[3]);
    const radius = +(polarMatch[2]||polarMatch[4]);
    return { type:'polar-pattern', params:{ count, radius, holeD: n[2]||4 }, operation:'add',
             color:ACCENTS[accentIdx++%ACCENTS.length], metalness:0.3, roughness:0.5,
             hollow:false, wall:3, fillet:0, chamfer:0, hasHole:false, text };
  }
  // Rect pattern: "3x2 grid spacing 20"
  const rectMatch = low.match(/(\d+)\s*[x×]\s*(\d+)\s+(?:grid|array|pattern)/);
  if (rectMatch) {
    const xn=+rectMatch[1], yn=+rectMatch[2];
    const spacing = namedNum(low,n,['spacing','space','gap']) ?? n[2] ?? 20;
    return { type:'rect-pattern', params:{ xn, yn, xs:spacing, ys:spacing, holeD:n[3]||4 }, operation:'add',
             color:ACCENTS[accentIdx++%ACCENTS.length], metalness:0.3, roughness:0.5,
             hollow:false, wall:3, fillet:0, chamfer:0, hasHole:false, text };
  }

  let type='box';
  for (const p of SHAPE_RE) if (p.re.test(low)) { type=p.type; break; }

  let color=null;
  for (const [name,hex] of Object.entries(COLOR_MAP)) if (low.includes(name)) { color=hex; break; }
  if (!color) color=ACCENTS[accentIdx++%ACCENTS.length];

  let metalness=0.25, roughness=0.45;
  if (/\b(metal|steel|iron|alum|copper|bronze|brass|titan|chrome|nickel)\b/i.test(low)) { metalness=0.85; roughness=0.15; }
  else if (/\b(matte|rough|concrete|stone|wood|rubber|ceramic)\b/i.test(low))          { metalness=0.0;  roughness=0.9;  }
  else if (/\b(plastic|glossy|shiny|polished|glass)\b/i.test(low))                     { metalness=0.05; roughness=0.05; }

  let params={};
  // Template types use their defaults — only override if numbers given
  if (['spur-gear','spring','hex-bolt','pcb-standoff','l-bracket','enclosure'].includes(type)) {
    const tmpl = TEMPLATES.find(t=>t.id===type);
    params = {...tmpl.params};
    if (n.length) { /* user-provided numbers override first param */ const keys=Object.keys(params); if(keys[0]) params[keys[0]]=n[0]; if(n[1]&&keys[1]) params[keys[1]]=n[1]; }
  } else if (type==='box') {
    const xyz = text.match(/(\d+\.?\d*)\s*[x×]\s*(\d+\.?\d*)\s*[x×]\s*(\d+\.?\d*)/i)
              ||text.match(/(\d+\.?\d*)\s+by\s+(\d+\.?\d*)\s+by\s+(\d+\.?\d*)/i);
    if (xyz)            params={x:+xyz[1],y:+xyz[2],z:+xyz[3]};
    else if (n.length>=3) params={x:n[0],y:n[1],z:n[2]};
    else if (n.length===2) params={x:n[0],y:n[0],z:n[1]};
    else if (n.length===1) params={x:n[0],y:n[0],z:n[0]};
    else params={x:40,y:40,z:20};
  } else if (type==='sphere') {
    params={ r: namedNum(low,n,['radius','r'])??n[0]??25 };
  } else if (type==='cylinder') {
    params={ r: namedNum(low,n,['radius','r'])??n[0]??15,
             h: namedNum(low,n,['height','h','length','l','tall'])??n[1]??n[0]??40 };
  } else if (type==='cone') {
    params={ r1:n[0]??20, r2:n[1]??3, h:n[2]??n[1]??40 };
  } else if (type==='torus') {
    const R=namedNum(low,n,['radius','r','R'])??n[0]??20;
    params={ R, t:namedNum(low,n,['tube','t','minor'])??n[1]??Math.max(3,R*0.25) };
  } else if (type==='wedge') {
    params={ x:n[0]??50, y:n[1]??30, z:n[2]??20 };
  }

  const hollow=/\b(hollow|shell|empty|thin.?wall)\b/i.test(low)||(type==='cylinder'&&/\bpipe\b/i.test(low));
  const wall=(()=>{ const m=low.match(/wall\s*(?:thickness\s*)?(\d+\.?\d*)/); return m?+m[1]:3; })();
  const fillet=(()=>{ const m=low.match(/(?:fillet|round(?:ed)?)\s*(?:edges?)?\s*(\d+\.?\d*)/); if(m)return +m[1]; return /\b(round(?:ed)?|smooth|soft|fillet)\b/i.test(low)?2:0; })();
  const chamfer=/\b(chamfer|bevel)\b/i.test(low)?1.5:0;
  const hasHole=/\b(hole|bore|drill|pierce|through.center)\b/i.test(low);

  // Stacking: "on top of" / "above" → position on top of last shape
  const stacking=/\b(on top of|above|stacked|stacked on)\b/i.test(low);

  const operation=/\b(cut|subtract|remove|minus)\b/i.test(low)?'cut'
    :/\b(add|union|join|merge)\b/i.test(low)&&state.shapes.length>0?'union':'add';

  return { type, params, color, metalness, roughness, hollow, wall, fillet, chamfer, hasHole, operation, stacking, text };
}

// ── CLAUDE API ────────────────────────────────────────────────────────────
const SYSTEM_PROMPT = `You are VibeCAD, an expert CadQuery 3D modeling assistant. Be concise — tokens are limited.

RESPOND IN EXACTLY THIS FORMAT (no text outside these tags):
<desc>One sentence max.</desc>
<preview>[{"type":"box","params":{"x":40,"y":40,"z":20},"color":4500138,"metalness":0.3,"roughness":0.4,"operation":"add","position":[0,0,0]}]</preview>
<code>
import cadquery as cq
result = (cq.Workplane("XY")...)
show_object(result)
</code>

PREVIEW rules: simplified bounding-box approximations only (box/cylinder/sphere). Max 6 shapes. Pure JSON, no comments.

CODE rules:
- NO comments, NO docstrings, NO long variable blocks at the top
- Write geometry immediately after imports
- Short variable names (t, r, h, w, d)
- Complete and runnable — must end with show_object(result)
- For complex shapes use polyline+extrude or revolve
- Assemble multiple parts with .union()/.cut() — do NOT use cq.Assembly()
- Assign final shape to variable named result before show_object(result)
- Avoid raw OCCT calls (cq.Face.makeFromWires, cq.Shell, cq.Solid.makeSolid)

CADQUERY REFERENCE:
.box(x,y,z) .sphere(r) .cylinder(h,r) .torus(r1,r2)
.shell(-t) .edges(sel).fillet(r) .chamfer(r)
.faces(sel).workplane().hole(d) .polarArray(r,0,360,n).hole(d)
.polyline(pts).close().extrude(h) .revolve(deg)
.cut(cq.Workplane().box(x,y,z)) .union(wp) .mirror("XY")
.translate([x,y,z]) .rotate([0,0,0],[0,0,1],deg)`;

async function callClaude(userMessage, onChunk) {
  if (!state.apiKey) throw new Error('No API key. Click ⚙ Settings to add your Anthropic key.');

  const currentCode = state.claudeCode || generateCode(state.shapes);
  const sysWithCtx = SYSTEM_PROMPT + `\n\nCurrent model code:\n\`\`\`python\n${currentCode}\n\`\`\``;

  const messages = [...state.conversationHistory, { role:'user', content:userMessage }];

  const res = await fetch('https://api.anthropic.com/v1/messages', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'x-api-key': state.apiKey,
      'anthropic-version': '2023-06-01',
      'anthropic-dangerous-direct-browser-access': 'true',
    },
    body: JSON.stringify({ model: state.model, max_tokens: 8096, stream: true,
      system: sysWithCtx, messages }),
  });

  if (!res.ok) {
    const err = await res.json().catch(()=>({error:{message:`HTTP ${res.status}`}}));
    throw new Error(err.error?.message || `API error: ${res.status}`);
  }

  const reader  = res.body.getReader();
  const decoder = new TextDecoder();
  let full = '';

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    const lines = decoder.decode(value).split('\n');
    for (const line of lines) {
      if (!line.startsWith('data: ')) continue;
      const data = line.slice(6).trim();
      if (data === '[DONE]') break;
      try {
        const ev = JSON.parse(data);
        if (ev.type==='content_block_delta' && ev.delta?.type==='text_delta') {
          full += ev.delta.text;
          onChunk?.(full);
        }
      } catch {}
    }
  }

  state.conversationHistory.push({ role:'user', content:userMessage });
  state.conversationHistory.push({ role:'assistant', content:full });
  if (state.conversationHistory.length > 20) state.conversationHistory.splice(0,2);

  return full;
}

function parseClaudeResponse(text) {
  const desc = text.match(/<desc>([\s\S]*?)<\/desc>/)?.[1]?.trim() || '';

  // Extract code — also handle ```python fences outside <code> tags
  let code = text.match(/<code>([\s\S]*?)<\/code>/)?.[1]?.trim() || '';
  if (!code) {
    const fenced = text.match(/```python([\s\S]*?)```/);
    if (fenced) code = fenced[1].trim();
  }

  // Extract preview JSON — strip markdown fences if Claude wrapped it
  let previewShapes = null;
  const previewRaw = text.match(/<preview>([\s\S]*?)<\/preview>/)?.[1]?.trim();
  if (previewRaw) {
    const cleaned = previewRaw.replace(/^```(?:json)?\s*/,'').replace(/\s*```$/,'').trim();
    try { previewShapes = JSON.parse(cleaned); }
    catch(e) { console.warn('Preview JSON parse failed:', e.message, '\nRaw:', cleaned.substring(0,200)); }
  }

  return { desc, previewShapes, code };
}

// ── CADQUERY CODE GENERATOR ───────────────────────────────────────────────
function shapeCode(s) {
  if (s.cqCode) return null; // template — use pre-generated code
  const q=s.params;
  switch(s.type){
    case 'box':      return `.box(${q.x}, ${q.y}, ${q.z})`;
    case 'sphere':   return `.sphere(${q.r})`;
    case 'cylinder': return `.cylinder(${q.h}, ${q.r})`;
    case 'cone':     return `.cone(${q.h}, ${q.r1}, ${q.r2})`;
    case 'torus':    return `.workplane().center(${q.R},0).circle(${q.t}).revolve()`;
    case 'wedge':    return `.wedge(${q.x}, ${q.y}, ${q.z}, 0, 0, ${q.x}, ${q.z})`;
    case 'polar-pattern': return `.faces(">Z").workplane().polarArray(${q.radius}, 0, 360, ${q.count}).hole(${q.holeD})`;
    case 'rect-pattern':  return `.faces(">Z").workplane().rarray(${q.xs}, ${q.ys}, ${q.xn}, ${q.yn}, True).hole(${q.holeD})`;
    default: return `.box(40, 40, 20)`;
  }
}

function mods(s) {
  const lines=[];
  if (s.fillet>0)  lines.push(`    .edges("|Z").fillet(${s.fillet})`);
  if (s.chamfer>0) lines.push(`    .edges("|Z").chamfer(${s.chamfer})`);
  if (s.hollow)    lines.push(`    .shell(-${s.wall})`);
  if (s.hasHole) {
    const q=s.params;
    const hr=(Math.min(q.x??q.r??20,q.y??q.r??20)*0.2*2).toFixed(1);
    lines.push(`    .faces(">Z").workplane().hole(${hr})`);
  }
  return lines.join('\n');
}

function generateCode(shapes) {
  if (!shapes.length) return `# VibeCAD — CadQuery Code Generator\n# Describe your shape in the chat →\n# Generated Python will appear here.`;

  // If all shapes have cqCode (templates), return combined
  const templateShapes = shapes.filter(s=>s.cqCode);
  if (templateShapes.length === shapes.length && shapes.length === 1)
    return templateShapes[0].cqCode;

  const base = shapes[0];
  const adds = shapes.filter((s,i)=>i>0 && s.operation!=='cut');
  const cuts = shapes.filter(s=>s.operation==='cut');

  const lines = [
    `import cadquery as cq`,``,
    `# VibeCAD — Generated CadQuery model`,
    `# Install: pip install cadquery`,
    `# Run in: CQ-Editor / cq-server / Jupyter`,``,
    `result = (`, `    cq.Workplane("XY")`,
    `    ${shapeCode(base)||'.box(40,40,20)'}`,
  ];
  const m0=mods(base); if(m0) lines.push(m0);
  for (const s of adds) {
    const ms=mods(s).replace(/^    /gm,'        ');
    lines.push(`    .union(`,'        cq.Workplane("XY")',`        ${shapeCode(s)||'.box(10,10,10)'}`)
    if(ms) lines.push(ms);
    lines.push(`    )`);
  }
  for (const s of cuts) {
    const ms=mods(s).replace(/^    /gm,'        ');
    lines.push(`    .cut(`,'        cq.Workplane("XY")',`        ${shapeCode(s)||'.sphere(5)'}`)
    if(ms) lines.push(ms);
    lines.push(`    )`);
  }
  lines.push(`)`,``,`show_object(result)  # CQ-Editor`,``,`# Export:`,`# cq.exporters.export(result, "model.step")`,`# cq.exporters.export(result, "model.stl")`);
  return lines.join('\n');
}

// ── SYNTAX HIGHLIGHTER ────────────────────────────────────────────────────
function highlight(code) {
  const esc = s=>s.replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;');
  return code.split('\n').map(line=>{
    let cmtIdx=-1,inStr=false,sc='';
    for(let i=0;i<line.length;i++){
      const c=line[i];
      if(!inStr&&(c==='"'||c==="'")){ inStr=true;sc=c; }
      else if(inStr&&c===sc){ inStr=false; }
      else if(!inStr&&c==='#'){ cmtIdx=i;break; }
    }
    const codePart=esc(cmtIdx>=0?line.slice(0,cmtIdx):line);
    const cmtPart=cmtIdx>=0?`<span class="cm">${esc(line.slice(cmtIdx))}</span>`:'';
    const strs=[];
    let r=codePart.replace(/(&quot;.*?&quot;|&#39;.*?&#39;)/g,m=>{ strs.push(`<span class="str">${m}</span>`);return `\x01${strs.length-1}\x01`; });
    r=r.replace(/\b(import|from|as|def|return|True|False|None|if|else|elif|for|while|in|not|and|or|with)\b/g,'<span class="kw">$1</span>')
       .replace(/\b(\d+\.?\d*)\b/g,'<span class="num">$1</span>')
       .replace(/\b(cq|Workplane|Vector|exporters)\b/g,'<span class="ty">$1</span>')
       .replace(/\.([a-zA-Z_]\w*)(?=\s*\()/g,'.<span class="fn">$1</span>')
       .replace(/([(){}[\],])/g,'<span class="punc">$1</span>');
    r=r.replace(/\x01(\d+)\x01/g,(_,i)=>strs[+i]);
    return r+cmtPart;
  }).join('\n');
}

function updateCode() {
  document.getElementById('code-display').innerHTML = highlight(state.claudeCode || generateCode(state.shapes));
}

// ── UI HELPERS ────────────────────────────────────────────────────────────
const msgEl   = document.getElementById('messages');
const inputEl = document.getElementById('vibe-input');

function msg(html, who='bot') {
  const d=document.createElement('div');
  d.className=`message ${who}`; d.innerHTML=html;
  msgEl.querySelector('.welcome')?.remove();
  msgEl.appendChild(d); msgEl.scrollTop=msgEl.scrollHeight;
  return d;
}

function status(txt, ms=2200) {
  const el=document.getElementById('vp-status');
  el.textContent=txt; el.classList.add('show');
  setTimeout(()=>el.classList.remove('show'),ms);
}

function updateCount() {
  const n=state.shapes.length;
  document.getElementById('vp-count').textContent=`${n} shape${n!==1?'s':''}`;
}

function saveScene() {
  if (!state.shapes.length && !state.claudeCode) { status('Nothing to save'); return; }
  const data = {
    version: 1,
    timestamp: new Date().toISOString(),
    shapes: state.shapes.map(s => ({
      type:s.type, params:{...s.params}, color:s.color, metalness:s.metalness, roughness:s.roughness,
      operation:s.operation, hollow:s.hollow, wall:s.wall, fillet:s.fillet, chamfer:s.chamfer,
      hasHole:s.hasHole, text:s.text, cqCode:s.cqCode||null,
      material:s.material||null, qty:s.qty??1, partNo:s.partNo||null, notes:s.notes||null,
      position: s.mesh ? [s.mesh.position.x, s.mesh.position.y, s.mesh.position.z] : [0,0,0],
    })),
    claudeCode: state.claudeCode || null,
    sessionTemplates: state.sessionTemplates.map(t=>({
      name:t.name, icon:t.icon, desc:t.desc, params:t.params,
      meshCode:t._meshCode||'', cqCode:t._cqCode||''
    })),
  };
  const json = JSON.stringify(data, null, 2);
  const a = Object.assign(document.createElement('a'), {
    href: URL.createObjectURL(new Blob([json],{type:'application/json'})),
    download: `vibecad_${new Date().toISOString().slice(0,10)}.vcad`
  });
  a.click(); URL.revokeObjectURL(a.href);
  status('Scene saved');
}

function loadScene(file) {
  const reader = new FileReader();
  reader.onload = e => {
    let data;
    try { data = JSON.parse(e.target.result); } catch { status('Invalid .vcad file'); return; }
    if (!data.version) { status('Unsupported file format'); return; }
    clearShapes(false);
    state.claudeCode = data.claudeCode || null;
    // Restore session templates
    state.sessionTemplates = [];
    for (const st of (data.sessionTemplates||[])) {
      try {
        const buildFn = new Function('THREE','matStd',`return (${st.meshCode})`)(THREE, matStd);
        const cqFn   = new Function(`return (${st.cqCode})`)();
        state.sessionTemplates.push({
          id:`session-${Date.now()}-${Math.random().toString(36).slice(2,6)}`,
          name:st.name, icon:st.icon, desc:st.desc, params:st.params, isSession:true,
          _meshCode:st.meshCode, _cqCode:st.cqCode,
          build(p){ return { mesh:buildFn({params:p,color:0x8899aa}), cqCode:cqFn({params:p}) }; }
        });
      } catch(err) { console.warn('Session template restore failed:', err); }
    }
    // Rebuild shapes
    for (const sd of (data.shapes||[])) {
      try {
        const mesh = buildMesh(sd);
        if (sd.position) mesh.position.set(...sd.position);
        const b = new THREE.Box3().setFromObject(mesh);
        if (mesh.position.y < -b.min.y) mesh.position.y = -b.min.y;
        mesh.castShadow=true; mesh.receiveShadow=true;
        group.add(mesh);
        state.shapes.push({...sd, mesh});
      } catch(err) { console.warn('Shape load failed:', err); }
    }
    updateCode(); updateCount(); renderHistory(); renderBOM(); renderTemplates(); focusCamera();
    status(`Loaded: ${state.shapes.length} shapes`);
  };
  reader.readAsText(file);
}

function focusCamera() {
  if (!state.shapes.length) return;
  const b = new THREE.Box3().setFromObject(group);
  const c = b.getCenter(new THREE.Vector3());
  const s = b.getSize(new THREE.Vector3()).length();
  controls.target.copy(c);
  controls.maxDistance = Math.max(800, s * 4);
  camera.far = Math.max(2000, s * 8);
  camera.updateProjectionMatrix();
  camera.position.copy(c).add(new THREE.Vector3(s, s * 0.7, s));
  // Scale fog density so shapes at camera distance stay visible
  if (scene.fog) scene.fog.density = Math.min(0.0022, 0.14 / s);
  controls.update();
}

// ── CQ BACKEND RENDERER ───────────────────────────────────────────────────
const CQ_BACKEND = 'http://localhost:8080';

async function renderCadQuery() {
  const code = state.claudeCode || generateCode(state.shapes);
  if (!code?.trim() || (!state.claudeCode && !state.shapes.length)) { status('No shapes to render — describe a shape or click a preset first'); return; }
  const btn = document.getElementById('btn-cq-render');
  btn.textContent = 'Rendering…'; btn.disabled = true;
  status('Sending to CadQuery backend…');
  try {
    const res = await fetch(`${CQ_BACKEND}/render`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ code })
    });
    if (!res.ok) {
      const err = await res.json().catch(() => ({ detail: res.statusText }));
      console.error('CadQuery render error:\n' + err.detail);
      // Show the first meaningful error line in the status bar
      const firstLine = (err.detail || '').split('\n').filter(l => l.trim() && !l.startsWith('Traceback') && !l.trim().startsWith('File '))[0] || 'Unknown error';
      status(`CQ Error: ${firstLine.slice(0, 120)}`);
      btn.textContent = 'Render CQ'; btn.disabled = false;
      return;
    }
    const buf = await res.arrayBuffer();
    const geometry = new STLLoader().parse(buf);
    geometry.computeBoundingBox(); geometry.center();
    const sz = new THREE.Vector3();
    geometry.boundingBox.getSize(sz);
    if (cqMesh) { cqGroup.remove(cqMesh); cqMesh.geometry.dispose(); }
    cqMesh = new THREE.Mesh(geometry, new THREE.MeshStandardMaterial({
      color: 0x7ab8d4, metalness: 0.25, roughness: 0.45
    }));
    cqMesh.castShadow = true; cqMesh.receiveShadow = true;
    cqMesh.position.y = sz.y / 2;
    cqGroup.add(cqMesh);
    group.visible = false; cqGroup.visible = true; cqMode = true;
    document.getElementById('vp-mode').textContent = 'CQ RENDER';
    btn.textContent = 'Preview'; btn.classList.add('active');
    focusCamera();
    status('CadQuery render loaded');
  } catch (e) {
    status('Backend not available — start VibeCAD (backend) server');
    btn.textContent = 'Render CQ';
  }
  btn.disabled = false;
}

function switchToPreview() {
  group.visible = true; cqGroup.visible = false; cqMode = false;
  document.getElementById('vp-mode').textContent = '';
  const btn = document.getElementById('btn-cq-render');
  btn.textContent = 'Render CQ'; btn.classList.remove('active');
  focusCamera();
}

function shapeIcon(type) {
  const icons={ box:'☐', sphere:'○', cylinder:'⌭', cone:'△', torus:'◎', wedge:'◺',
    'spur-gear':'⚙', spring:'〰', 'hex-bolt':'🔩', 'pcb-standoff':'📏',
    'l-bracket':'⌐', enclosure:'⬜', 'polar-pattern':'⊕', 'rect-pattern':'⊞',
    'scroll-housing':'🌀', 'rect-duct':'▬', 'round-duct':'◯', 'rect-to-round':'⬡',
    'damper':'≡', 'plenum':'⬚', 'axial-fan':'✳' };
  return icons[type]||'●';
}

function shapeDims(s) {
  const q=s.params;
  if (!q) return '';
  if (s.type==='box')      return `${q.x}×${q.y}×${q.z}mm`;
  if (s.type==='sphere')   return `r=${q.r}mm`;
  if (s.type==='cylinder') return `r=${q.r}, h=${q.h}mm`;
  if (s.type==='cone')     return `r₁=${q.r1}, r₂=${q.r2}`;
  if (s.type==='torus')    return `R=${q.R}, t=${q.t}`;
  if (s.type==='spur-gear')return `${q.teeth}T, m=${q.module}`;
  if (s.type==='spring')   return `${q.turns} turns, r=${q.radius}`;
  if (s.type==='hex-bolt') return `M${(q.shaftR*2).toFixed(0)}×${q.shaftL}`;
  return Object.values(q).slice(0,2).join(', ');
}

const DEFAULT_MATERIALS = {
  'box':'Steel','sphere':'Aluminum','cylinder':'Steel','cone':'Aluminum',
  'torus':'Steel','wedge':'Steel','spur-gear':'Steel','spring':'Spring Steel',
  'hex-bolt':'Grade 8 Steel','pcb-standoff':'Brass','l-bracket':'Aluminum',
  'enclosure':'Aluminum','polar-pattern':'Steel','rect-pattern':'Steel',
  'scroll-housing':'Cast Aluminum',
  'rect-duct':'Galvanized Steel','round-duct':'Galvanized Steel','rect-to-round':'Galvanized Steel',
  'damper':'Aluminum','plenum':'Galvanized Steel','axial-fan':'Aluminum'
};
function defaultMaterial(type){ return DEFAULT_MATERIALS[type]||'Steel'; }

function renderBOM() {
  const wrap = document.getElementById('bom-table-wrap');
  if (!state.shapes.length) { wrap.innerHTML='<div class="bom-empty">No shapes yet. Add shapes to populate the BOM.</div>'; return; }
  wrap.innerHTML = `<table class="bom-table">
    <thead><tr>
      <th>#</th><th>Name</th><th>Dimensions</th>
      <th>Material</th><th>Qty</th><th>Part No.</th><th>Notes</th>
    </tr></thead>
    <tbody>
      ${state.shapes.map((s,i)=>`<tr>
        <td class="bom-num">${i+1}</td>
        <td class="bom-name">${s.type.replace(/-/g,' ').replace(/\b\w/g,c=>c.toUpperCase())}</td>
        <td class="bom-dims">${shapeDims(s)}</td>
        <td>${s.material||defaultMaterial(s.type)}</td>
        <td>${s.qty??1}</td>
        <td>${s.partNo||'—'}</td>
        <td>${s.notes||''}</td>
      </tr>`).join('')}
    </tbody>
  </table>`;
}

function renderHistory() {
  const list=document.getElementById('history-list');
  if (!state.shapes.length) { list.innerHTML='<div class="history-empty">No shapes yet</div>'; return; }
  list.innerHTML=state.shapes.map((s,i)=>`
    <div class="history-item ${i===state.selectedIdx?'selected':''}" data-idx="${i}">
      <div class="hi-icon">${shapeIcon(s.type)}</div>
      <div class="hi-info">
        <div class="hi-name">${s.type.replace(/-/g,' ').replace(/\b\w/g,c=>c.toUpperCase())}</div>
        <div class="hi-dims">${shapeDims(s)}</div>
      </div>
      <button class="hi-del" data-idx="${i}" title="Delete">✕</button>
    </div>`).join('');
}

// ── SHAPE SELECTION (raycasting) ──────────────────────────────────────────
let mouseDownPos=null;
canvas.addEventListener('mousedown', e=>{ mouseDownPos={x:e.clientX,y:e.clientY}; });
canvas.addEventListener('mouseup', e=>{
  if (!mouseDownPos) return;
  const dx=e.clientX-mouseDownPos.x, dy=e.clientY-mouseDownPos.y;
  mouseDownPos=null;
  if (dx*dx+dy*dy>16) return; // drag, not click
  const rect=canvas.getBoundingClientRect();
  const mouse=new THREE.Vector2(
    ((e.clientX-rect.left)/rect.width)*2-1,
    -((e.clientY-rect.top)/rect.height)*2+1
  );
  const ray=new THREE.Raycaster();
  ray.setFromCamera(mouse,camera);
  const all=[];
  group.traverse(o=>{ if(o.isMesh) all.push(o); });
  const hits=ray.intersectObjects(all,false);
  if (!hits.length) { deselectShape(); return; }
  const hitObj=hits[0].object;
  let found=-1;
  for(let i=0;i<state.shapes.length;i++){
    if(!state.shapes[i].mesh) continue;
    let inside=false;
    state.shapes[i].mesh.traverse(c=>{ if(c===hitObj) inside=true; });
    if(inside){ found=i; break; }
  }
  if(found>=0) selectShape(found); else deselectShape();
});

// Hover outline on mousemove (throttled to ~25Hz)
canvas.addEventListener('mousemove', e => {
  const now = performance.now();
  if (now - lastHoverTime < 40) return;
  lastHoverTime = now;
  if (!state.shapes.length) { hoverBox.visible=false; return; }
  const rect = canvas.getBoundingClientRect();
  const mouse = new THREE.Vector2(
    ((e.clientX-rect.left)/rect.width)*2-1,
    -((e.clientY-rect.top)/rect.height)*2+1
  );
  const ray = new THREE.Raycaster();
  ray.setFromCamera(mouse, camera);
  const all = []; group.traverse(o=>{ if(o.isMesh) all.push(o); });
  const hits = ray.intersectObjects(all, false);
  if (!hits.length) { hoverBox.visible=false; hoverIdx=-1; return; }
  const hitObj = hits[0].object;
  let found=-1;
  for(let i=0;i<state.shapes.length;i++){
    if(!state.shapes[i].mesh) continue;
    let inside=false;
    state.shapes[i].mesh.traverse(c=>{ if(c===hitObj) inside=true; });
    if(inside){ found=i; break; }
  }
  if (found < 0) { hoverBox.visible=false; hoverIdx=-1; return; }
  if (found !== hoverIdx) {
    hoverIdx = found;
    const b = new THREE.Box3().setFromObject(state.shapes[found].mesh);
    const size = b.getSize(new THREE.Vector3());
    const center = b.getCenter(new THREE.Vector3());
    hoverBox.scale.copy(size);
    hoverBox.position.copy(center);
  }
  hoverBox.visible = true;
});
canvas.addEventListener('mouseleave', ()=>{ hoverBox.visible=false; hoverIdx=-1; });

function selectShape(idx) {
  deselectShape(false);
  state.selectedIdx=idx;
  const s=state.shapes[idx];
  if(s?.mesh){
    s.mesh.traverse(o=>{ if(o.isMesh&&o.material){
      if(!o.material._origEmissive){ o.material._origEmissive=o.material.emissive?.clone()||new THREE.Color(0); }
      o.material.emissive=new THREE.Color(0x4adeaa);
      o.material.emissiveIntensity=0.25;
    }});
  }
  renderHistory(); renderBOM();
  showParamEditor(idx);
  // Switch to history tab
  switchTab('history');
}

function deselectShape(update=true) {
  if(state.selectedIdx>=0){
    const s=state.shapes[state.selectedIdx];
    if(s?.mesh){
      s.mesh.traverse(o=>{ if(o.isMesh&&o.material&&o.material._origEmissive){
        o.material.emissive.copy(o.material._origEmissive);
        o.material.emissiveIntensity=0;
      }});
    }
  }
  state.selectedIdx=-1;
  document.getElementById('param-editor').classList.remove('show');
  if(update) { renderHistory(); renderBOM(); }
}

function showParamEditor(idx) {
  const s=state.shapes[idx]; if(!s) return;
  document.getElementById('pe-title').textContent=
    s.type.replace(/-/g,' ').replace(/\b\w/g,c=>c.toUpperCase());
  const fields=document.getElementById('pe-fields');
  fields.innerHTML=Object.entries(s.params||{}).map(([k,v])=>`
    <div class="pe-field">
      <div class="pe-label">${k}</div>
      <input class="pe-input" data-key="${k}" type="number" value="${v}" step="0.5">
    </div>`).join('')+`
  <div class="pe-section">BOM Info</div>
  <div class="pe-field">
    <div class="pe-label">Material</div>
    <input class="pe-input pe-bom" data-bom="material" type="text" value="${s.material||defaultMaterial(s.type)}" placeholder="e.g. Steel">
  </div>
  <div class="pe-field">
    <div class="pe-label">Qty</div>
    <input class="pe-input pe-bom" data-bom="qty" type="number" value="${s.qty??1}" min="1" step="1">
  </div>
  <div class="pe-field">
    <div class="pe-label">Part No.</div>
    <input class="pe-input pe-bom" data-bom="partNo" type="text" value="${s.partNo||''}" placeholder="—">
  </div>
  <div class="pe-field">
    <div class="pe-label">Notes</div>
    <input class="pe-input pe-bom" data-bom="notes" type="text" value="${s.notes||''}" placeholder="">
  </div>
  <div class="pe-section">Position</div>
  <div class="pe-field">
    <div class="pe-label">X</div>
    <input class="pe-input pe-pos" data-key="pos-x" type="number" value="${(s.mesh?.position.x??0).toFixed(1)}" step="1">
  </div>
  <div class="pe-field">
    <div class="pe-label">Y</div>
    <input class="pe-input pe-pos" data-key="pos-y" type="number" value="${(s.mesh?.position.y??0).toFixed(1)}" step="1">
  </div>
  <div class="pe-field">
    <div class="pe-label">Z</div>
    <input class="pe-input pe-pos" data-key="pos-z" type="number" value="${(s.mesh?.position.z??0).toFixed(1)}" step="1">
  </div>`;
  document.getElementById('param-editor').classList.add('show');
}

// ── TEMPLATES UI ──────────────────────────────────────────────────────────
function tcCardHTML(t) {
  return `<div class="tc" data-tid="${t.id}">
    <div class="tc-icon">${t.icon}</div>
    <div class="tc-name">${t.name}</div>
    <div class="tc-desc">${t.desc}</div>
    <div class="tc-params">
      ${Object.entries(t.params).map(([k,v])=>`
        <div class="tc-field">
          <span>${k}</span>
          <input class="tc-input" data-key="${k}" type="number" value="${v}" step="0.5">
        </div>`).join('')}
      <button class="tc-gen" data-tid="${t.id}">Generate →</button>
    </div>
  </div>`;
}
function renderTemplates() {
  document.getElementById('template-grid').innerHTML = TEMPLATES.map(tcCardHTML).join('');
  // Session templates
  const sec = document.getElementById('session-tmpl-section');
  const grid = document.getElementById('session-tmpl-grid');
  if (state.sessionTemplates.length) {
    sec.style.display = 'block';
    grid.innerHTML = state.sessionTemplates.map(tcCardHTML).join('');
  } else {
    sec.style.display = 'none';
  }
}

// ── SHAPE MANAGEMENT ──────────────────────────────────────────────────────
function saveSnapshot() {
  state.undoStack.push({
    shapeParams: state.shapes.map(s=>({ ...s, mesh:null })),
    claudeCode: state.claudeCode,
    conversationHistory: [...state.conversationHistory],
  });
  if (state.undoStack.length > 30) state.undoStack.shift();
}

function addShape(parsed) {
  saveSnapshot();
  const mesh=buildMesh(parsed);

  // Assembly snapping: snap on top of currently selected shape
  if (state.selectedIdx >= 0 && parsed.operation !== 'cut') {
    const selMesh = state.shapes[state.selectedIdx]?.mesh;
    if (selMesh) {
      const b = new THREE.Box3().setFromObject(selMesh);
      mesh.position.x = selMesh.position.x;
      mesh.position.z = selMesh.position.z;
      mesh.position.y = b.max.y;
      parsed.stacking = true;
    }
  } else if (parsed.stacking && state.shapes.length>0) {
    // NLP "on top of" stacking to last shape
    const prevMesh=state.shapes[state.shapes.length-1].mesh;
    if (prevMesh) {
      const b=new THREE.Box3().setFromObject(prevMesh);
      mesh.position.y = b.max.y;
    }
  } else if (state.shapes.length>0 && parsed.operation==='add') {
    // Default: slight spiral offset so shapes don't overlap
    const n=state.shapes.length;
    const r=70, angle=n*2.1;
    mesh.position.x += Math.cos(angle)*r*(n*0.2);
    mesh.position.z += Math.sin(angle)*r*(n*0.2);
  }

  group.add(mesh);
  const shapeEntry = { ...parsed, mesh, position:[mesh.position.x, mesh.position.y, mesh.position.z] };
  state.shapes.push(shapeEntry);
  updateCode(); updateCount(); renderHistory(); renderBOM();
  focusCamera();
}

function addClaudeShapes(previewShapes) {
  if (state.aiMode==='replace') {
    clearShapes(false);
  }
  if (!previewShapes) return;
  for (const sd of previewShapes) {
    const parsed={
      type: sd.type||'box', params: sd.params||{x:40,y:40,z:20},
      color: sd.color||0x4adeaa, metalness: sd.metalness??0.3, roughness: sd.roughness??0.45,
      operation: sd.operation||'add', hollow:false, wall:3, fillet:0, chamfer:0, hasHole:false,
      text:'(Claude-generated)'
    };
    const mesh=buildMesh(parsed);
    if(sd.position) mesh.position.set(...sd.position);
    const b=new THREE.Box3().setFromObject(mesh);
    if(mesh.position.y<-b.min.y) mesh.position.y=-b.min.y;
    mesh.castShadow=true; mesh.receiveShadow=true;
    group.add(mesh);
    state.shapes.push({ ...parsed, mesh });
  }
  updateCount(); renderHistory(); renderBOM(); focusCamera();
}

function clearShapes(saveUndo=true) {
  if(saveUndo) saveSnapshot();
  deselectShape(false);
  state.shapes.forEach(s=>{
    group.remove(s.mesh);
    s.mesh?.traverse(o=>{ if(o.isMesh){ o.geometry.dispose(); o.material.dispose?.(); }});
  });
  state.shapes=[];
  state.claudeCode=null;
  if (cqMesh) { cqGroup.remove(cqMesh); cqMesh.geometry.dispose(); cqMesh = null; }
  cqGroup.visible = false;
  if (cqMode) switchToPreview();
  updateCode(); updateCount(); renderHistory(); renderBOM();
}

function undoLast() {
  if(!state.undoStack.length){ msg('Nothing to undo.'); return; }
  const snap=state.undoStack.pop();
  // Clear current
  state.shapes.forEach(s=>{
    group.remove(s.mesh);
    s.mesh?.traverse(o=>{ if(o.isMesh){ o.geometry.dispose(); o.material.dispose?.(); }});
  });
  state.shapes=[];
  state.claudeCode=snap.claudeCode;
  state.conversationHistory=snap.conversationHistory;
  // Rebuild meshes, restoring saved positions
  for (const sp of snap.shapeParams) {
    const mesh=buildMesh(sp);
    if (sp.position) mesh.position.set(...sp.position);
    group.add(mesh);
    state.shapes.push({ ...sp, mesh });
  }
  state.selectedIdx=-1;
  updateCode(); updateCount(); renderHistory(); renderBOM();
  msg('Undone.','bot');
}

function deleteShapeAt(idx) {
  saveSnapshot();
  const s=state.shapes[idx];
  if(s?.mesh){
    group.remove(s.mesh);
    s.mesh.traverse(o=>{ if(o.isMesh){ o.geometry.dispose(); o.material.dispose?.(); }});
  }
  state.shapes.splice(idx,1);
  if(state.selectedIdx===idx) state.selectedIdx=-1;
  document.getElementById('param-editor').classList.remove('show');
  updateCode(); updateCount(); renderHistory(); renderBOM();
}

function scaleLast(f) {
  const last=state.shapes[state.shapes.length-1]; if(!last) return;
  last.mesh.scale.multiplyScalar(f);
  for(const k of Object.keys(last.params)) last.params[k]=+(last.params[k]*f).toFixed(2);
  updateCode();
  msg(`Scaled ${f>1?'up':'down'}. Params updated.`,'bot');
}

// ── MAIN PROCESS INPUT ────────────────────────────────────────────────────
async function processInput(text) {
  if(!text.trim()) return;
  msg(text,'user');

  const low=text.trim().toLowerCase();
  if(/^(clear|reset|new|wipe)$/.test(low)){ clearShapes(); msg('Cleared. Start fresh!'); return; }
  if(/^(undo|back|remove last)$/.test(low)){ undoLast(); return; }
  if(/^(bigger|larger|scale up)$/.test(low)&&state.shapes.length){ scaleLast(1.5); return; }
  if(/^(smaller|tinier|scale down)$/.test(low)&&state.shapes.length){ scaleLast(1/1.5); return; }
  if(/^(help|\?)$/.test(low)){
    msg(`<span class="hi">Shapes:</span> box, sphere, cylinder, cone, torus, wedge, gear, spring, bolt, standoff, bracket, enclosure<br>
<span class="hi">Patterns:</span> "4 holes in a 20mm circle", "3x2 grid spacing 15"<br>
<span class="hi">Mods:</span> hollow, rounded, fillet, chamfer, hole, metal, rough…<br>
<span class="hi">Commands:</span> undo, clear, bigger, smaller<br>
<span class="hi">AI mode:</span> enable in ⚙ Settings for complex shapes`);
    return;
  }

  if (state.useAI && state.apiKey) {
    await processWithClaude(text);
  } else {
    const parsed=parse(text);
    addShape(parsed);
    // Build response message
    const name=`<span class="hi">${parsed.type.replace(/-/g,' ').replace(/\b\w/g,c=>c.toUpperCase())}</span>`;
    const dims=shapeDims(parsed);
    const tags=[];
    if(parsed.hollow) tags.push('hollow');
    if(parsed.fillet>0) tags.push(`fillet ${parsed.fillet}`);
    if(parsed.hasHole) tags.push('center hole');
    msg(`${name} ${dims?`<span class="hi2">${dims}</span>`:''} created${tags.length?`<br><small class="hi2">${tags.join(' · ')}</small>`:''}`,'bot');
  }
}

async function processWithClaude(text) {
  state.streaming=true;
  const thinkingMsg=msg(`<div class="thinking-dots"><span>●</span><span>●</span><span>●</span></div>`,'bot');
  const codeEl=document.getElementById('code-display');
  codeEl.textContent='# Claude is generating…';

  try {
    let streamText='';
    const full=await callClaude(text, chunk=>{
      streamText=chunk;
      // Live-stream code if visible
      const codeMatch=chunk.match(/<code>([\s\S]*?)(?:<\/code>|$)/);
      if(codeMatch) codeEl.textContent=codeMatch[1].trim();
    });

    const {desc, previewShapes, code} = parseClaudeResponse(full);
    thinkingMsg.innerHTML=desc||'Model generated.';

    addClaudeShapes(previewShapes);
    if(code){
      if(state.aiMode==='replace') state.claudeCode=code;
      else state.claudeCode=(state.claudeCode?state.claudeCode+'\n\n# --- Added ---\n'+code:code);
    }
    updateCode();

    if (!previewShapes?.length && code)  msg(`<span class="hi2">Code generated</span> — 3D preview not available for this geometry. Check the <b>Code</b> tab to run it in CQ-Editor.`,'bot');
    else if (!previewShapes?.length && !code) msg(`<span class="warn">Response may have been cut off. Try a simpler request or switch to a more capable model.</span>`,'bot');
  } catch(e) {
    thinkingMsg.innerHTML=`<span class="warn">⚠ ${e.message}</span>`;
  }
  state.streaming=false;
}

// ── TAB SWITCHING ─────────────────────────────────────────────────────────
function switchTab(name) {
  document.querySelectorAll('.rtab').forEach(b=>b.classList.toggle('active',b.dataset.t===name));
  document.querySelectorAll('.rtab-content').forEach(c=>c.classList.toggle('active',c.id===`rtab-${name}`));
}

// ── SETTINGS SYNC ─────────────────────────────────────────────────────────
function syncSettingsUI() {
  document.getElementById('api-key-input').value=state.apiKey;
  document.getElementById('use-ai-toggle').checked=state.useAI;
  document.getElementById('model-select').value=state.model;
  document.getElementById('ai-mode-replace').checked=state.aiMode==='replace';
  document.getElementById('ai-mode-add').checked=state.aiMode==='add';
  const pill=document.getElementById('ai-pill');
  pill.textContent=state.useAI&&state.apiKey?'AI':'REGEX';
  pill.className=`ai-pill ${state.useAI&&state.apiKey?'on':'off'}`;
}

function saveSettings() {
  state.apiKey  = document.getElementById('api-key-input').value.trim();
  state.useAI   = document.getElementById('use-ai-toggle').checked;
  state.model   = document.getElementById('model-select').value;
  state.aiMode  = document.querySelector('input[name="ai-mode"]:checked').value;
  localStorage.setItem('vc_api_key',  state.apiKey);
  localStorage.setItem('vc_use_ai',   state.useAI);
  localStorage.setItem('vc_model',    state.model);
  localStorage.setItem('vc_ai_mode',  state.aiMode);
  syncSettingsUI();
  document.getElementById('settings-modal').classList.remove('show');
  status(state.useAI&&state.apiKey?'AI mode enabled':'Saved (using REGEX mode)');
}

// ── DEEP BUILD ────────────────────────────────────────────────────────────
const PLAN_PROMPT = `You are a mechanical CAD planning assistant. Given a geometry description, decompose it into sub-components.
Return ONLY valid JSON — no markdown, no other text:
{"summary":"one sentence","parts":[{"name":"snake_case_name","desc":"what it is and key dimensions"}]}
Max 8 parts. Keep each "desc" under 12 words. No preview array — just summary and parts.`;

const RESEARCH_PROMPT = `You are a Three.js and CadQuery expert. Given a mechanical or HVAC component name, design a complete parametric 3D template.

Return ONLY valid JSON — no markdown fences, no explanation:
{"name":"Human Readable Name","icon":"single emoji","desc":"one line description","params":{"key":defaultNumber},"meshCode":"function build({params={},color=0x8899aa}={}){ const grp=new THREE.Group(); /* build using THREE and matStd globals */ return grp; }","cqCode":"function genCQ({params={}}={}){ return \`import cadquery as cq\\nresult = ...\`; }"}

RULES for meshCode:
- THREE and matStd(color,metalness,roughness) are available as globals
- Use only: BoxGeometry, CylinderGeometry, SphereGeometry, ExtrudeGeometry, TubeGeometry, RingGeometry
- Build a THREE.Group, add meshes to it, return the group
- Place geometry so it sits on Y=0 ground plane
- No import statements

RULES for cqCode:
- Returns a function that takes {params:{}} and returns a Python string
- Use template literals with \${params.key} interpolation
- Python code must end with show_object(result)
- Keep it concise — under 30 lines`;

const CODE_FROM_PLAN_PROMPT = `You are an expert CadQuery Python programmer. Write COMPLETE runnable CadQuery code from a given plan.
Return ONLY Python code — no markdown fences, no explanation, no comments.
- import cadquery as cq at top
- Build each component as a cq.Workplane, assemble with .union()/.cut() — do NOT use cq.Assembly()
- Assign the final assembled result to a variable named result
- End with show_object(result)
- No docstrings or inline comments — code only
- Avoid raw OCCT primitives (cq.Face.makeFromWires, cq.Shell, cq.Solid.makeSolid) — use Workplane methods only`;

const VALIDATE_PROMPT = `You are a CadQuery geometry validator. Reason carefully inside <thinking> tags, then output ONLY corrected Python code after them.

INSIDE <thinking> — work through every part step by step:
1. Z-positions: for cylinder(h,r).translate([x,y,tz]) compute z_min=tz-h/2, z_max=tz+h/2. For box(x,y,z).translate([tx,ty,tz]) compute z_min=tz-z/2, z_max=tz+z/2. List every part's z range.
2. Connectivity: parts that should touch must share a face (z_max of lower == z_min of upper). Note any gaps and the exact translation fix needed.
3. Dimensions: check each diameter, height, wall thickness, bolt circle against the spec.
4. API issues: flag any .fillet()/.chamfer() on polyline geometry, cq.Wire.makeSpline, circle(0).

AFTER </thinking> — output the corrected Python code with NO other text:
- First line is "import cadquery as cq" (or equivalent)
- No markdown fences, no explanation, no headers
- Last line is show_object(result)`;


async function callClaudeRaw(systemPrompt, messages, maxTokens=2000) {
  if (!state.apiKey) throw new Error('No API key. Click ⚙ to add one.');
  const res = await fetch('https://api.anthropic.com/v1/messages', {
    method:'POST',
    headers:{
      'Content-Type':'application/json',
      'x-api-key':state.apiKey,
      'anthropic-version':'2023-06-01',
      'anthropic-dangerous-direct-browser-access':'true',
    },
    body: JSON.stringify({ model:state.model, max_tokens:maxTokens, system:systemPrompt, messages }),
  });
  if (!res.ok) {
    const err = await res.json().catch(()=>({error:{message:`HTTP ${res.status}`}}));
    throw new Error(err.error?.message||`API error: ${res.status}`);
  }
  return (await res.json()).content[0].text;
}

async function researchTemplate(query) {
  if (!state.apiKey) { status('API key required for Research'); return; }
  const btn = document.getElementById('research-btn');
  btn.classList.add('busy'); btn.textContent = '…';
  try {
    const raw = await callClaudeRaw(RESEARCH_PROMPT, [{role:'user', content:query}], 3000);
    const cleaned = raw.replace(/^```(?:json)?\s*/,'').replace(/\s*```$/,'').trim();
    const data = JSON.parse(cleaned);
    // Compile meshCode — THREE and matStd passed as arguments
    const buildFn = new Function('THREE','matStd', `return (${data.meshCode})`)(THREE, matStd);
    // Compile cqCode
    const cqFn = new Function(`return (${data.cqCode})`)();
    state.sessionTemplates.push({
      id: `session-${Date.now()}`,
      name: data.name, icon: data.icon, desc: data.desc, params: data.params,
      isSession: true, _meshCode: data.meshCode, _cqCode: data.cqCode,
      build(p){ return { mesh:buildFn({params:p, color:0x8899aa}), cqCode:cqFn({params:p}) }; }
    });
    renderTemplates();
    status(`"${data.name}" template added`);
  } catch(err) {
    status(`Research failed: ${err.message}`);
    console.error('Research error:', err);
  } finally {
    btn.classList.remove('busy'); btn.textContent = 'Research →';
  }
}

async function processWithDeepBuild(text) {
  state.streaming = true;
  const codeEl = document.getElementById('code-display');
  saveSnapshot();

  // ── Pass 1: Plan ──────────────────────────────────────────────────────
  const planMsg = msg(`<div class="thinking-dots"><span>●</span><span>●</span><span>●</span></div> <span class="hi2">Planning geometry…</span>`, 'bot');
  codeEl.textContent = '# Deep Build — planning…';

  let plan;
  try {
    const raw = await callClaudeRaw(PLAN_PROMPT, [{role:'user', content:text}], 1500);
    const cleaned = raw.replace(/^```(?:json)?\s*/,'').replace(/\s*```$/,'').trim();
    try {
      plan = JSON.parse(cleaned);
    } catch(parseErr) {
      // Try to salvage a truncated response by closing open structures
      const salvage = cleaned.replace(/,\s*$/, '') + (cleaned.includes('"preview"') ? ']}' : '],"preview":[]}');
      try { plan = JSON.parse(salvage); } catch(_) { throw new Error(`Plan JSON truncated — try a shorter description or retry. (${parseErr.message})`); }
    }
  } catch(e) {
    planMsg.innerHTML = `<span class="warn">⚠ Planning failed: ${e.message}</span>`;
    state.streaming = false; return;
  }

  const partList = plan.parts.map(p=>`<span class="deep-part">· ${p.name.replace(/_/g,' ')}: ${p.desc}</span>`).join('<br>');
  planMsg.innerHTML = `<span class="hi">📐 ${plan.summary}</span><div class="deep-step">${partList}</div>`;

  // preview removed from plan to keep JSON compact — no preview during Deep Build

  // ── Pass 2: Code ──────────────────────────────────────────────────────
  const codeMsg = msg(`<div class="thinking-dots"><span>●</span><span>●</span><span>●</span></div> <span class="hi2">Writing code for ${plan.parts.length} component${plan.parts.length!==1?'s':''}…</span>`, 'bot');
  codeEl.textContent = '# Deep Build — writing code…';

  try {
    const messages = [
      {role:'user', content: text},
      {role:'assistant', content: JSON.stringify(plan)},
      {role:'user', content: `Write the complete CadQuery Python code for this design. Code only, no markdown, no comments.`},
    ];
    const raw = await callClaudeRaw(CODE_FROM_PLAN_PROMPT, messages, 6000);
    const code = raw.replace(/^```(?:python)?\s*/,'').replace(/\s*```$/,'').trim();

    state.claudeCode = code;
    updateCode(); switchTab('code');
    codeMsg.innerHTML = `<span class="hi">✓ Code written</span> — ${plan.parts.length} components. Validating…`;

    // ── Pass 3: Validate & fix ─────────────────────────────────────────────
    const validateMsg = msg(`<div class="thinking-dots"><span>●</span><span>●</span><span>●</span></div> <span class="hi2">Checking geometry & positions…</span>`, 'bot');
    codeEl.textContent = '# Deep Build — validating positions & dimensions…';
    try {
      const validateMessages = [
        { role: 'user',      content: text },
        { role: 'assistant', content: `Plan:\n${JSON.stringify(plan)}\n\nCode:\n${code}` },
        { role: 'user',      content: `Review and fix the code above against the requirements. Work through every part's Z position step by step, check all dimensions match the spec, and fix any issues. Return only corrected Python code.` },
      ];
      const rawV = await callClaudeRaw(VALIDATE_PROMPT, validateMessages, 8000);
      // Strip any leading prose/reasoning and markdown fences — extract pure Python
      // Find first line that looks like Python code (import, def, #, or an identifier)
      // Strip <thinking>...</thinking> block (reasoning stays hidden, code comes after)
      const stripped = rawV.replace(/<thinking>[\s\S]*?<\/thinking>/i, '').trim();
      // Also strip any markdown fences
      const noFences = stripped.replace(/^```(?:python)?\s*/,'').replace(/\s*```$/,'').trim();
      // Fallback: find first Python line in case any prose still precedes the code
      const lines = noFences.split('\n');
      const codeStart = lines.findIndex(l => /^(import |from |def |#|[a-zA-Z_]\w*\s*[=(])/.test(l.trim()));
      const trimmedLines = codeStart >= 0 ? lines.slice(codeStart) : lines;
      while (trimmedLines.length && trimmedLines[trimmedLines.length-1].trim().startsWith('```')) trimmedLines.pop();
      const fixedCode = trimmedLines.join('\n').trim();

      if (fixedCode && fixedCode !== code) {
        state.claudeCode = fixedCode;
        updateCode();
        validateMsg.innerHTML = `<span class="hi">✓ Validation fixed issues</span> — code updated. See <b>Code</b> tab.`;
      } else {
        validateMsg.innerHTML = `<span class="hi">✓ Validation passed</span> — no issues found.`;
      }
      // Store final (possibly corrected) code in history
      state.conversationHistory.push({role:'user', content:text});
      state.conversationHistory.push({role:'assistant', content:`Plan: ${JSON.stringify(plan)}\n\nCode:\n${state.claudeCode}`});
      if (state.conversationHistory.length > 20) state.conversationHistory.splice(0,2);
      codeMsg.innerHTML = `<span class="hi">✓ Code written</span> — ${plan.parts.length} components built.`;
    } catch(e) {
      validateMsg.innerHTML = `<span class="hi2">Validation skipped</span> — ${e.message}`;
      state.conversationHistory.push({role:'user', content:text});
      state.conversationHistory.push({role:'assistant', content:`Plan: ${JSON.stringify(plan)}\n\nCode:\n${code}`});
    }

  } catch(e) {
    codeMsg.innerHTML = `<span class="warn">⚠ Code generation failed: ${e.message}</span>`;
  }

  state.streaming = false;
}

// ── EVENT HANDLERS ────────────────────────────────────────────────────────
function doSend() {
  const t = inputEl.value.trim(); if (!t || state.streaming) return;
  inputEl.value = '';
  if (state.deepBuild && state.useAI && state.apiKey) processWithDeepBuild(t);
  else processInput(t);
}
document.getElementById('send-btn').onclick = doSend;
document.getElementById('deep-btn').onclick = () => {
  state.deepBuild = !state.deepBuild;
  document.getElementById('deep-btn').classList.toggle('active', state.deepBuild);
  status(state.deepBuild ? '⚡ Deep Build ON — multi-pass planning + code' : 'Deep Build OFF');
};
inputEl.addEventListener('keydown',e=>{
  if(e.key==='Enter'&&!e.shiftKey){ e.preventDefault(); doSend(); }
});
document.querySelectorAll('.preset-btn').forEach(b=>b.addEventListener('click',()=>{ inputEl.value=b.dataset.p; inputEl.focus(); }));

document.getElementById('btn-wireframe').addEventListener('click',function(){
  state.wireframe=!state.wireframe; this.classList.toggle('active',state.wireframe);
  document.getElementById('vp-mode').textContent=state.wireframe?'WIREFRAME':'';
  group.traverse(o=>{ if(o.isMesh) o.material.wireframe=state.wireframe; });
});
document.getElementById('btn-reset').onclick=()=>{ camera.position.set(90,70,90); controls.target.set(0,0,0); };
document.getElementById('btn-undo').onclick=undoLast;
document.getElementById('btn-save').onclick=saveScene;
document.getElementById('btn-load').onclick=()=>document.getElementById('file-load').click();
document.getElementById('file-load').addEventListener('change',e=>{ if(e.target.files[0]){ loadScene(e.target.files[0]); e.target.value=''; } });
document.getElementById('btn-clear').onclick=()=>{ clearShapes(); msgEl.innerHTML=''; msg('Cleared. Describe a shape!'); };
document.getElementById('btn-export').onclick=()=>{
  if(!state.shapes.length&&!state.claudeCode){ status('No shapes to export!'); return; }
  const code=state.claudeCode||generateCode(state.shapes);
  const a=Object.assign(document.createElement('a'),{ href:URL.createObjectURL(new Blob([code],{type:'text/plain'})), download:'vibecad_model.py' });
  a.click(); URL.revokeObjectURL(a.href); status('Exported vibecad_model.py');
};
document.getElementById('btn-copy').onclick=()=>{
  navigator.clipboard.writeText(state.claudeCode||generateCode(state.shapes));
  status('Code copied!');
};
document.getElementById('btn-cq-render').onclick = () => { if (cqMode) switchToPreview(); else renderCadQuery(); };
document.getElementById('btn-settings').onclick=()=>{ syncSettingsUI(); document.getElementById('settings-modal').classList.add('show'); };
document.getElementById('close-modal').onclick=()=>document.getElementById('settings-modal').classList.remove('show');
document.getElementById('settings-modal').addEventListener('click',e=>{ if(e.target===e.currentTarget) e.currentTarget.classList.remove('show'); });
document.getElementById('save-settings').onclick=saveSettings;
document.getElementById('ai-pill').addEventListener('click',()=>{
  if(!state.apiKey){ document.getElementById('btn-settings').click(); return; }
  state.useAI=!state.useAI; localStorage.setItem('vc_use_ai',state.useAI); syncSettingsUI();
  status(`${state.useAI?'AI mode enabled':'REGEX mode'}`);
});

// Right panel tabs
document.querySelectorAll('.rtab').forEach(b=>b.addEventListener('click',()=>switchTab(b.dataset.t)));

// History interactions
document.getElementById('history-list').addEventListener('click',e=>{
  const item=e.target.closest('.history-item');
  const del=e.target.closest('.hi-del');
  if(del){ deleteShapeAt(+del.dataset.idx); return; }
  if(item){ selectShape(+item.dataset.idx); }
});

// Template interactions
document.getElementById('template-grid').addEventListener('click',e=>{
  const tc=e.target.closest('.tc');
  const gen=e.target.closest('.tc-gen');
  if(gen){
    e.stopPropagation();
    const tid=gen.dataset.tid;
    const tmpl=TEMPLATES.find(t=>t.id===tid)||state.sessionTemplates.find(t=>t.id===tid); if(!tmpl) return;
    const params={...tmpl.params};
    tc.querySelectorAll('.tc-input').forEach(inp=>{ params[inp.dataset.key]=+inp.value; });
    saveSnapshot();
    const {mesh,cqCode}=tmpl.build(params);
    group.add(mesh);
    state.shapes.push({ type:tid, params, color:0xaaaacc, metalness:0.5, roughness:0.3,
      operation:'add', hollow:false, wall:3, fillet:0, chamfer:0, hasHole:false,
      text:`${tmpl.name} template`, mesh, cqCode });
    updateCode(); updateCount(); renderHistory(); renderBOM(); focusCamera();
    msg(`<span class="hi">${tmpl.name}</span> generated from template`,'bot');
    return;
  }
  if(tc){ tc.classList.toggle('open'); }
});

// Param editor
document.getElementById('pe-close').onclick=()=>{ deselectShape(); };
document.getElementById('pe-apply').onclick=()=>{
  const idx=state.selectedIdx; if(idx<0) return;
  const s=state.shapes[idx];
  document.querySelectorAll('#pe-fields .pe-input:not(.pe-bom):not(.pe-pos)').forEach(inp=>{
    s.params[inp.dataset.key]=+inp.value;
  });
  // Save BOM fields
  document.querySelectorAll('#pe-fields .pe-bom').forEach(inp=>{
    const k=inp.dataset.bom;
    s[k] = k==='qty' ? +inp.value : inp.value;
  });
  // Rebuild mesh
  group.remove(s.mesh);
  s.mesh?.traverse(o=>{ if(o.isMesh){ o.geometry.dispose(); o.material.dispose?.(); }});
  const newMesh=buildMesh(s);
  // Apply position offsets from param editor
  const posX = +(document.querySelector('#pe-fields [data-key="pos-x"]')?.value||0);
  const posY = +(document.querySelector('#pe-fields [data-key="pos-y"]')?.value||0);
  const posZ = +(document.querySelector('#pe-fields [data-key="pos-z"]')?.value||0);
  newMesh.position.set(posX, posY, posZ);
  s.position = [posX, posY, posZ];
  group.add(newMesh); s.mesh=newMesh;
  deselectShape(false); selectShape(idx);
  updateCode(); renderHistory(); renderBOM();
  status('Params applied');
};
document.getElementById('pe-delete').onclick=()=>{ const idx=state.selectedIdx; if(idx>=0) deleteShapeAt(idx); };

document.addEventListener('keydown',e=>{
  if(document.activeElement===inputEl) return;
  if((e.key==='z'||e.key==='Z')&&(e.ctrlKey||e.metaKey)) undoLast();
  if(e.key==='Escape') deselectShape();
});

// ── RESEARCH ──────────────────────────────────────────────────────────────
document.getElementById('research-btn').onclick = () => {
  const q = document.getElementById('research-input').value.trim();
  if (!q) return;
  researchTemplate(q);
};
document.getElementById('research-input').addEventListener('keydown', e => {
  if (e.key === 'Enter') document.getElementById('research-btn').click();
});

// ── BOM EXPORT ────────────────────────────────────────────────────────────
document.getElementById('btn-bom-csv').onclick = () => {
  if (!state.shapes.length) { status('No shapes in BOM'); return; }
  const hdr = ['#','Name','Dimensions','Material','Qty','Part No.','Notes'];
  const rows = state.shapes.map((s,i) => [
    i+1,
    s.type.replace(/-/g,' ').replace(/\b\w/g,c=>c.toUpperCase()),
    shapeDims(s),
    s.material||defaultMaterial(s.type),
    s.qty??1,
    s.partNo||'',
    s.notes||''
  ].map(v=>`"${String(v).replace(/"/g,'""')}"`).join(','));
  const csv = [hdr.join(','), ...rows].join('\n');
  const a = Object.assign(document.createElement('a'), {
    href: URL.createObjectURL(new Blob([csv],{type:'text/csv'})),
    download: 'vibecad_bom.csv'
  });
  a.click(); URL.revokeObjectURL(a.href); status('BOM exported as CSV');
};

document.getElementById('btn-bom-print').onclick = () => {
  if (!state.shapes.length) { status('No shapes in BOM'); return; }
  const rows = state.shapes.map((s,i) => `<tr>
    <td>${i+1}</td>
    <td>${s.type.replace(/-/g,' ').replace(/\b\w/g,c=>c.toUpperCase())}</td>
    <td>${shapeDims(s)}</td>
    <td>${s.material||defaultMaterial(s.type)}</td>
    <td>${s.qty??1}</td>
    <td>${s.partNo||'—'}</td>
    <td>${s.notes||''}</td>
  </tr>`).join('');
  const w = window.open('','_blank','width=960,height=640');
  w.document.write(`<!DOCTYPE html><html><head><title>VibeCAD BOM</title>
  <style>
    body{font-family:sans-serif;padding:28px;color:#111}
    h2{margin:0 0 4px;font-size:20px}
    .meta{color:#666;font-size:12px;margin-bottom:18px}
    table{border-collapse:collapse;width:100%;font-size:13px}
    th,td{border:1px solid #ddd;padding:7px 10px;text-align:left}
    th{background:#f0f0f0;font-weight:600}
    tr:nth-child(even){background:#fafafa}
    .print-btn{margin-top:16px;padding:7px 18px;background:#111;color:#fff;border:none;border-radius:5px;cursor:pointer;font-size:13px}
    @media print{.print-btn{display:none}}
  </style></head><body>
  <h2>VibeCAD — Bill of Materials</h2>
  <div class="meta">Generated: ${new Date().toLocaleString()} &nbsp;|&nbsp; ${state.shapes.length} item${state.shapes.length!==1?'s':''}</div>
  <table>
    <thead><tr><th>#</th><th>Name</th><th>Dimensions</th><th>Material</th><th>Qty</th><th>Part No.</th><th>Notes</th></tr></thead>
    <tbody>${rows}</tbody>
  </table>
  <button class="print-btn" onclick="window.print()">Print / Save PDF</button>
  </body></html>`);
  w.document.close();
};

// ── INIT ──────────────────────────────────────────────────────────────────
syncSettingsUI();
renderTemplates();
updateCode();
inputEl.focus();
console.log('%cVibeCAD v2 loaded ✓','color:#4adeaa;font-size:14px;font-weight:bold');
