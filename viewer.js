import {
  CubismFramework, CubismMoc, CubismMatrix44, CubismRenderer_WebGL, CubismShaderManager_WebGL,
  CubismModelSettingJson, CubismMotion, CubismMotionManager, CubismExpressionMotion,
  CubismExpressionMotionManager, CubismPhysics, CubismEyeBlink,
} from './vendor/cubism-framework.js';

const canvas = document.querySelector('#stage');
const status = document.querySelector('#status');
const controls = document.querySelector('#controls');
const options = document.querySelector('#options');
const mobile = matchMedia('(max-width: 720px)');
const clamp = (value, low, high) => Math.min(high, Math.max(low, value));
const shaders = new URL('./vendor/Shaders/WebGL/', import.meta.url).href;

async function request(url, method) {
  const response = await fetch(url);
  if (!response.ok) throw new Error(`${response.status}: ${url}`);
  return response[method]();
}

async function uploadTexture(gl, url) {
  const image = await createImageBitmap(await request(url, 'blob'), { premultiplyAlpha: 'premultiply' });
  try {
    const texture = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, texture);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, image);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.generateMipmap(gl.TEXTURE_2D);
    return texture;
  } finally {
    image.close();
  }
}

async function loadModel(gl) {
  const base = new URL('./models/fumino_01l/fumino_01l.model3.json', import.meta.url);
  const configData = await request(base, 'arrayBuffer');
  const config = JSON.parse(new TextDecoder().decode(configData));
  const refs = config.FileReferences;
  const idManager = CubismFramework.getIdManager();
  const effectIds = name => (config.Groups.find(group => group.Name === name)?.Ids || [])
    .map(id => idManager.getId(id));
  const eyeBlinkIds = effectIds('EyeBlink');
  const lipSyncIds = effectIds('LipSync');
  const get = path => request(new URL(path, base), 'arrayBuffer');
  const [mocBytes, physicsBytes, textures, expressions, motions] = await Promise.all([
    get(refs.Moc),
    get(refs.Physics),
    Promise.all(refs.Textures.map(path => uploadTexture(gl, new URL(path, base)))),
    Promise.all(refs.Expressions.map(async ({ Name, File }) => {
      const buffer = await get(File);
      return [Name, CubismExpressionMotion.create(buffer, buffer.byteLength)];
    })),
    Promise.all(Object.entries(refs.Motions).map(async ([group, [ref]]) => {
      const buffer = await get(ref.File);
      const motion = CubismMotion.create(buffer, buffer.byteLength);
      motion.setLoop(group === 'Idle');
      motion.setLoopFadeIn(false);
      motion.setFadeInTime(ref.FadeInTime);
      motion.setFadeOutTime(ref.FadeOutTime);
      motion.setEffectIds(eyeBlinkIds, lipSyncIds);
      return [group, motion];
    })),
  ]);

  const moc = CubismMoc.create(mocBytes, true);
  if (!moc || moc.getMocVersion() !== 5) throw new Error('模型需要支持 MOC3 v5 的 Cubism Core。');
  const model = moc.createModel();
  if (!model) throw new Error('Cubism Core 无法初始化模型。');
  model.saveParameters();
  model.update();

  const renderer = new CubismRenderer_WebGL();
  renderer.initialize(model);
  renderer.setClippingMaskBufferSize(512);
  renderer.startUp(gl);
  renderer.setIsPremultipliedAlpha(true);
  textures.forEach((texture, index) => renderer.bindTexture(index, texture));
  renderer.loadShaders(shaders);
  const shader = CubismShaderManager_WebGL.getInstance().getShader(gl);
  const shaderDeadline = performance.now() + 15000;
  while (!shader._isShaderLoaded) {
    if (performance.now() >= shaderDeadline) throw new Error('WebGL 着色器载入超时。');
    await new Promise(requestAnimationFrame);
  }

  const settings = new CubismModelSettingJson(configData, configData.byteLength);
  const blink = CubismEyeBlink.create(settings);
  blink.setBlinkingInterval(4.8);
  blink.setBlinkingSetting(.09, .04, .15);
  const physics = CubismPhysics.create(physicsBytes, physicsBytes.byteLength);
  const physicsConfig = JSON.parse(new TextDecoder().decode(physicsBytes));
  const physicsIds = physicsConfig.PhysicsSettings.flatMap(setting => setting.Output.map(({ Destination }) => Destination.Id));
  physics.stabilization(model);
  return { model, moc, renderer, blink, physics, physicsConfig, physicsIds, config,
    expressions: new Map(expressions), motions: new Map(motions) };
}

function createCamera(model) {
  const matrix = new CubismMatrix44();
  const state = { view: 'portrait', zoom: 1, x: 0, y: 0 };
  let pxPerUnit, centerX, centerY, layoutKey;

  function update() {
    const width = canvas.clientWidth;
    const height = canvas.clientHeight;
    const dpr = Math.min(devicePixelRatio || 1, 2);
    const screenWidth = Math.round(width * dpr);
    const screenHeight = Math.round(height * dpr);
    if (canvas.width !== screenWidth || canvas.height !== screenHeight) {
      canvas.width = screenWidth;
      canvas.height = screenHeight;
    }
    const key = [width, height, state.view, state.zoom, state.x, state.y].join();
    if (key === layoutKey) return;
    layoutKey = key;

    const isMobile = mobile.matches;
    const left = isMobile ? 12 : clamp(width * .34, 294, 550);
    const usableHeight = Math.max(140, height - (isMobile ? 178 : 108));
    const usableWidth = Math.max(170, width - left - (isMobile ? 12 : 28));
    const pixelsPerSource = state.view === 'full'
      ? Math.min(usableHeight / 2690, usableWidth / 1060)
      : Math.min(usableHeight / (isMobile ? 1470 : 1460), usableWidth / 1040);
    const sourceToModel = model.getCanvasHeight() / 2780;
    pxPerUnit = pixelsPerSource * state.zoom / sourceToModel;
    centerX = left + usableWidth * .5 + state.x - (835 - 686) * pixelsPerSource * state.zoom;
    centerY = (isMobile ? 104 : 72) + (1390 - 120) * pixelsPerSource * state.zoom + state.y;
    matrix.setMatrix(new Float32Array([
      2 * pxPerUnit / width, 0, 0, 0,
      0, 2 * pxPerUnit / height, 0, 0,
      0, 0, 1, 0,
      2 * centerX / width - 1, 1 - 2 * centerY / height, 0, 1,
    ]));
  }

  function pointAt(x, y) {
    return [(x - centerX) / pxPerUnit, (centerY - y) / pxPerUnit];
  }

  function pointOnScreen(x, y) {
    return [centerX + x * pxPerUnit, centerY - y * pxPerUnit];
  }

  function zoomAt(factor, x, y) {
    const [mx, my] = pointAt(x, y);
    state.zoom = clamp(state.zoom * factor, .55, 2.8);
    update();
    const [nextX, nextY] = pointOnScreen(mx, my);
    state.x += x - nextX;
    state.y += y - nextY;
    update();
  }

  function reset(view) {
    Object.assign(state, { view, zoom: 1, x: 0, y: 0 });
    update();
  }

  update();
  return { matrix, state, update, pointAt, pointOnScreen, zoomAt, reset };
}

function wireInput(camera, hit, tap, target) {
  const pointers = new Map();
  let dragged = false;
  let pinch = null;
  const position = event => [event.offsetX, event.offsetY];
  const midpoint = () => {
    const [[x1, y1], [x2, y2]] = [...pointers.values()].map(p => p.last);
    return { x: (x1 + x2) / 2, y: (y1 + y2) / 2, span: Math.hypot(x2 - x1, y2 - y1) };
  };

  canvas.addEventListener('pointerdown', event => {
    if (event.button !== 0 || pointers.size >= 2) return;
    const point = position(event);
    canvas.setPointerCapture(event.pointerId);
    if (!pointers.size) dragged = false;
    pointers.set(event.pointerId, { start: point, last: point });
    if (pointers.size === 2) {
      pinch = midpoint();
      dragged = true;
    }
    target(...point);
  });

  canvas.addEventListener('pointermove', event => {
    const point = position(event);
    const pointer = pointers.get(event.pointerId);
    target(...point);
    if (!pointer) {
      if (event.pointerType === 'mouse') canvas.classList.toggle('hittable', Boolean(hit(...point)));
      return;
    }
    const [lastX, lastY] = pointer.last;
    pointer.last = point;
    if (pointers.size === 2 && pinch) {
      const next = midpoint();
      camera.state.x += next.x - pinch.x;
      camera.state.y += next.y - pinch.y;
      camera.update();
      camera.zoomAt(Math.max(8, next.span) / Math.max(8, pinch.span), next.x, next.y);
      pinch = next;
    } else if (event.pointerType === 'mouse' || event.pointerType === 'pen') {
      const [sx, sy] = pointer.start;
      if (dragged || Math.hypot(point[0] - sx, point[1] - sy) > 5) {
        dragged = true;
        camera.state.x += point[0] - lastX;
        camera.state.y += point[1] - lastY;
        camera.update();
        canvas.classList.add('dragging');
      }
    } else if (Math.hypot(point[0] - pointer.start[0], point[1] - pointer.start[1]) > 9) {
      dragged = true;
    }
  });

  function endPointer(event) {
    if (!pointers.delete(event.pointerId)) return;
    if (event.type === 'pointerup' && !dragged) {
      const area = hit(...position(event));
      if (area) tap(`Tap${area}`);
    }
    pinch = null;
    if (!pointers.size) {
      canvas.classList.remove('dragging');
      if (event.pointerType !== 'mouse') target(null);
    }
  }

  for (const type of ['pointerup', 'pointercancel', 'lostpointercapture']) canvas.addEventListener(type, endPointer);
  canvas.addEventListener('pointerleave', () => { if (!pointers.size) target(null); });
  canvas.addEventListener('wheel', event => {
    event.preventDefault();
    const delta = event.deltaY * (event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? canvas.clientHeight : 1);
    camera.zoomAt(Math.exp(clamp(-delta * .0012, -.7, .7)), ...position(event));
  }, { passive: false });
}

function setPressed(selector, key, value) {
  for (const button of document.querySelectorAll(selector)) {
    button.setAttribute('aria-pressed', String(button.dataset[key] === value));
  }
}

function startGallery(gl, assets) {
  const { model, renderer, blink, physics, physicsIds, physicsConfig, motions, expressions, config, moc } = assets;
  const getId = id => CubismFramework.getIdManager().getId(id);
  const set = (id, value) => model.setParameterValueById(getId(id), value);
  const get = id => model.getParameterValueById(getId(id));
  const tracking = document.querySelector('#tracking');
  const blinking = document.querySelector('#blinking');
  const simulate = document.querySelector('#physics');
  const idle = new CubismMotionManager();
  const tap = new CubismMotionManager();
  const faces = new CubismExpressionMotionManager();
  const camera = createCamera(model);
  const aim = { x: 0, y: 0, targetX: 0, targetY: 0 };
  const hitAreas = config.HitAreas.map(({ Id, Name }) => [Name, model.getDrawableIndex(getId(Id))]);
  let motion = 'Idle';
  let expression = 'default_smile';
  const costume = { from: 0, value: 0, target: 0, elapsed: 1 };
  let frames = 0;
  let physicsActive = true;
  let time = performance.now();
  let stopped = false;
  idle.startMotionPriority(motions.get('Idle'), false, 1);

  function startMotion(group) {
    if (group === 'Idle') tap.stopAllMotions();
    else tap.startMotionPriority(motions.get(group), false, 3);
    motion = group;
    setPressed('[data-motion]', 'motion', group);
  }

  function startExpression(name) {
    faces.startMotion(expressions.get(name), false);
    expression = name;
    setPressed('[data-expression]', 'expression', name);
  }

  function bounds(name, index) {
    const vertices = model.getDrawableVertexPositions(index);
    let left = Infinity, right = -Infinity, bottom = Infinity, top = -Infinity;
    for (let i = 0; i < vertices.length; i += 2) {
      left = Math.min(left, vertices[i]);
      right = Math.max(right, vertices[i]);
      bottom = Math.min(bottom, vertices[i + 1]);
      top = Math.max(top, vertices[i + 1]);
    }
    const sourceToModel = model.getCanvasHeight() / 2780;
    if (name === 'Head') top += 72 * sourceToModel;
    if (name === 'Body') {
      left -= 150 * sourceToModel;
      right += 150 * sourceToModel;
      bottom -= 400 * sourceToModel;
    }
    return { left, right, bottom, top };
  }

  function hit(x, y) {
    const [mx, my] = camera.pointAt(x, y);
    for (const [name, index] of hitAreas) {
      const { left, right, bottom, top } = bounds(name, index);
      if (mx >= left && mx <= right && my >= bottom && my <= top) return name;
    }
    return null;
  }

  function target(x, y) {
    const [headX, headY] = camera.pointOnScreen(.075, .61);
    aim.targetX = x === null ? 0 : clamp((x - headX) / (canvas.clientWidth * .37), -1, 1);
    aim.targetY = x === null ? 0 : clamp((headY - y) / (canvas.clientHeight * .48), -1, 1);
  }

  wireInput(camera, hit, startMotion, target);
  for (const button of document.querySelectorAll('[data-costume]')) {
    button.addEventListener('click', () => {
      const next = Number(button.dataset.costume);
      if (next === costume.target) return;
      costume.from = costume.value;
      costume.target = next;
      costume.elapsed = matchMedia('(prefers-reduced-motion: reduce)').matches ? 1 : 0;
      setPressed('[data-costume]', 'costume', button.dataset.costume);
    });
  }
  for (const button of document.querySelectorAll('[data-motion]')) {
    button.addEventListener('click', () => startMotion(button.dataset.motion));
  }
  for (const button of document.querySelectorAll('[data-expression]')) {
    button.addEventListener('click', () => startExpression(button.dataset.expression));
  }
  for (const button of document.querySelectorAll('[data-view]')) {
    button.addEventListener('click', () => {
      camera.reset(button.dataset.view);
      setPressed('[data-view]', 'view', button.dataset.view);
    });
  }
  document.querySelector('#reset').addEventListener('click', () => {
    camera.reset('portrait');
    setPressed('[data-view]', 'view', 'portrait');
  });
  tracking.addEventListener('change', () => target(null));
  canvas.addEventListener('webglcontextlost', event => {
    event.preventDefault();
    stopped = true;
    status.textContent = '图形连接已中断，正在等待恢复…';
    status.hidden = false;
    options.disabled = true;
  });
  canvas.addEventListener('webglcontextrestored', () => location.reload());

  function draw(now) {
    if (stopped) return;
    const dt = clamp((now - time) / 1000, 0, .05);
    time = now;
    if (dt > 0) {
      camera.update();
      model.loadParameters();
      const smoothing = 1 - Math.exp(-10 * dt);
      aim.x += ((tracking.checked ? aim.targetX : 0) - aim.x) * smoothing;
      aim.y += ((tracking.checked ? aim.targetY : 0) - aim.y) * smoothing;
      set('ParamAngleX', 30 * aim.x);
      set('ParamAngleY', 30 * aim.y);
      set('ParamAngleZ', 18 * aim.x * Math.abs(aim.y));
      set('ParamEyeBallX', aim.x);
      set('ParamEyeBallY', aim.y);
      if (blinking.checked) blink.updateParameters(model, dt);
      idle.updateMotion(model, dt);
      set('ParamBodyAngleX', get('ParamBodyAngleX') + 6 * aim.x);
      if (motion !== 'Idle') {
        tap.updateMotion(model, dt);
        if (tap.isFinished()) startMotion('Idle');
      }
      faces.updateMotion(model, dt);
      costume.elapsed = Math.min(1, costume.elapsed + dt / .28);
      const fade = costume.elapsed ** 2 * (3 - 2 * costume.elapsed);
      costume.value = costume.from + (costume.target - costume.from) * fade;
      set('ParamCostume', costume.value);
      if (simulate.checked) {
        if (!physicsActive) physics.stabilization(model);
        physics.evaluate(model, dt);
      }
      physicsActive = simulate.checked;
      model.update();
    }
    const viewport = [0, 0, canvas.width, canvas.height];
    gl.viewport(...viewport);
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT);
    renderer.setMvpMatrix(camera.matrix);
    renderer.setRenderState(null, viewport);
    renderer.drawModel();
    frames++;
    requestAnimationFrame(draw);
  }

  if (new URLSearchParams(location.search).has('audit')) {
    window.fuminoAudit = () => ({
      core: Live2DCubismCore.Version.csmGetVersion(),
      moc: moc.getMocVersion(),
      drawables: model.getDrawableCount(),
      webgl: gl.getParameter(gl.VERSION),
      frames, motion, expression, camera: { ...camera.state },
      parameters: Object.fromEntries([
        'ParamAngleX', 'ParamAngleY', 'ParamEyeBallX', 'ParamEyeBallY', 'ParamEyeLOpen',
        'ParamCostume', 'ParamMouthOpenY', 'ParamMouthForm', 'ParamEyeTear', 'ParamPupilScale',
        'ParamBlush', 'ParamBreath', ...physicsIds,
      ].map(id => [id, get(id)])),
      chains: physicsConfig.Meta.PhysicsSettingCount,
      physicsFps: physicsConfig.Meta.Fps,
      hitCenters: Object.fromEntries(hitAreas.map(([name, index]) => {
        const { left, right, bottom, top } = bounds(name, index);
        return [name, camera.pointOnScreen((left + right) / 2, (bottom + top) / 2)];
      })),
    });
  }
  draw(performance.now());
  options.disabled = false;
  status.hidden = true;
  document.documentElement.dataset.ready = 'true';
}

document.querySelector('#theme').addEventListener('click', event => {
  const dark = document.documentElement.dataset.theme !== 'dark';
  document.documentElement.dataset.theme = dark ? 'dark' : 'light';
  event.currentTarget.setAttribute('aria-pressed', dark);
  event.currentTarget.textContent = dark ? '日间' : '夜间';
});
if (mobile.matches) controls.open = false;

async function main() {
  if (!globalThis.Live2DCubismCore) throw new Error('无法加载 Live2D 官方核心。');
  if (!CubismFramework.startUp()) throw new Error('Cubism Core 启动失败。');
  CubismFramework.initialize();
  const gl = canvas.getContext('webgl2', { alpha: true, premultipliedAlpha: true });
  if (!gl) throw new Error('请在支持 WebGL 2 的浏览器中打开。');
  startGallery(gl, await loadModel(gl));
}

main().catch(error => {
  status.textContent = error.message;
  status.setAttribute('role', 'alert');
  console.error(error);
});
