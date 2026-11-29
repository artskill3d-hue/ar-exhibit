/* ============================================================
   Кастомные A-Frame-компоненты для AR-оверлеев.
   Всё, что специфично для MindAR / A-Frame, живёт здесь,
   чтобы контент-файл оставался простым.
   ============================================================ */

const AFRAME = window.AFRAME;
const THREE = AFRAME.THREE;

/* ---------- утилиты ---------- */

function canvasTexture(canvas) {
  const tex = new THREE.CanvasTexture(canvas);
  if ("colorSpace" in tex) tex.colorSpace = THREE.SRGBColorSpace;
  else tex.encoding = THREE.sRGBEncoding;
  tex.anisotropy = 4;
  tex.needsUpdate = true;
  return tex;
}

function waitForScene(el) {
  if (el.sceneEl && el.sceneEl.hasLoaded) return Promise.resolve(el.sceneEl);
  return new Promise((resolve) => el.sceneEl.addEventListener("loaded", () => resolve(el.sceneEl), { once: true }));
}

/**
 * Габариты модели в её СОБСТВЕННЫХ координатах.
 * Важно: Box3.setFromObject() считает по world-матрицам, а у маркера
 * они меняются каждый кадр — размер «плавал» бы в зависимости от того,
 * поймался ли уже плакат. Поэтому переводим всё в систему координат модели.
 */
function measureLocal(root) {
  root.updateMatrixWorld(true);
  const toLocal = new THREE.Matrix4().copy(root.matrixWorld).invert();
  const box = new THREE.Box3();
  const tmpBox = new THREE.Box3();
  const matrix = new THREE.Matrix4();

  root.traverse((object) => {
    const geometry = object.geometry;
    if (!geometry) return;
    if (!geometry.boundingBox) geometry.computeBoundingBox();
    if (!geometry.boundingBox) return;

    tmpBox.copy(geometry.boundingBox);
    matrix.multiplyMatrices(toLocal, object.matrixWorld);
    tmpBox.applyMatrix4(matrix);
    box.union(tmpBox);
  });

  return box;
}

/* ---------- 1. Модель: автоподгонка размера ---------- */

/**
 * fit-model="size: 0.35; bottom: true"
 * Масштабирует загруженную glTF-модель так, чтобы её максимальный габарит
 * был равен `size` (в долях ширины маркера), центрирует по X/Z
 * и (опционально) ставит «на пол» по Y.
 */
AFRAME.registerComponent("fit-model", {
  schema: {
    size: { type: "number", default: 0.35 },
    bottom: { type: "boolean", default: false },
  },

  init() {
    this._applied = false;

    this._onModelLoaded = (evt) => this._apply(evt.detail?.model);
    this._onObjectSet = (evt) => {
      if (evt.detail?.type === "mesh") this._apply(evt.detail.object);
    };

    this.el.addEventListener("model-loaded", this._onModelLoaded);
    this.el.addEventListener("object3dset", this._onObjectSet);

    // Страховка: модель могла загрузиться раньше, чем компонент
    // успел подписаться на события (гонка при кэшированных ассетах).
    const existing = this.el.getObject3D("mesh");
    if (existing) this._apply(existing);

    // И вторая страховка: события могли прийти до готовности геометрии.
    this._attempts = 0;
    this.tick = () => {
      if (this._applied) {
        this.tick = () => {};
        return;
      }
      if (++this._attempts > 300) {
        this.tick = () => {};
        console.warn("[ar] fit-model: не дождался геометрии модели");
        return;
      }
      const mesh = this.el.getObject3D("mesh");
      if (mesh) this._apply(mesh);
    };
  },

  _apply(root) {
    if (!root || this._applied) return;

    const box = measureLocal(root);
    if (box.isEmpty() || !isFinite(box.max.x)) return;

    const size = new THREE.Vector3();
    const center = new THREE.Vector3();
    box.getSize(size);
    box.getCenter(center);

    const maxDim = Math.max(size.x, size.y, size.z) || 1;
    const scale = this.data.size / maxDim;

    this.el.object3D.scale.setScalar(scale);
    root.position.set(-center.x, this.data.bottom ? -box.min.y : -center.y, -center.z);

    this._applied = true;
    this.el.dataset.modelSize = `${(size.x * scale).toFixed(2)}×${(size.y * scale).toFixed(2)}×${(size.z * scale).toFixed(2)}`;
  },

  remove() {
    this.el.removeEventListener("model-loaded", this._onModelLoaded);
    this.el.removeEventListener("object3dset", this._onObjectSet);
  },
});

/* ---------- 2. Анимации glTF ---------- */

/**
 * auto-animate — проигрывает все клипы, которые есть в модели.
 * Управление: el.components['auto-animate'].play() / .pause()
 */
AFRAME.registerComponent("auto-animate", {
  init() {
    this.mixer = null;
    this.playing = true;

    this.el.addEventListener("model-loaded", (evt) => {
      const clips = evt.detail.model?.animations || [];
      if (!clips.length) return;
      this.mixer = new THREE.AnimationMixer(evt.detail.model);
      clips.forEach((clip) => this.mixer.clipAction(clip).play());
    });

    this.tick = (t, dt) => {
      if (this.mixer && this.playing) this.mixer.update(dt / 1000);
    };
  },
  // имена не play/pause: их вызывает сам A-Frame при старте сцены
  startAnimation() {
    this.playing = true;
  },

  stopAnimation() {
    this.playing = false;
  },
});

/* ---------- 3. Видео на плоскости ---------- */

/**
 * overlay-video="src: url(...); width: 0.9; loop: true; muted: true"
 * Создаёт <video> с playsinline и рисует его как текстуру.
 * Управление: el.components['overlay-video'].play() / .pause()
 */
AFRAME.registerComponent("overlay-video", {
  schema: {
    src: { type: "string" },
    width: { type: "number", default: 0.8 },
    loop: { type: "boolean", default: true },
    muted: { type: "boolean", default: true },
    opacity: { type: "number", default: 1 },
  },

  init() {
    const { src, loop, muted, opacity } = this.data;

    const video = document.createElement("video");
    // attributes (not just properties) must be set BEFORE src — иначе iOS
    // открывает видео на весь экран вместо инлайн-воспроизведения
    video.setAttribute("playsinline", "");
    video.setAttribute("webkit-playsinline", "");
    video.playsInline = true;
    if (muted) video.setAttribute("muted", "");
    video.muted = muted;
    video.loop = loop;
    // "none": не тянем мегабайты видео при старте — загрузка начнётся,
    // когда посетитель реально наведётся на плакат
    video.preload = "none";
    video.crossOrigin = "anonymous";
    video.src = src;
    this.video = video;

    const texture = new THREE.VideoTexture(video);
    texture.minFilter = THREE.LinearFilter;
    texture.magFilter = THREE.LinearFilter;
    if ("colorSpace" in texture) texture.colorSpace = THREE.SRGBColorSpace;

    const material = new THREE.MeshBasicMaterial({
      map: texture,
      transparent: true,
      opacity,
      depthWrite: false,
      toneMapped: false,
    });

    this.mesh = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), material);
    this.mesh.visible = false;
    this.el.object3D.add(this.mesh);

    const resize = () => {
      const w = this.data.width;
      const vw = video.videoWidth || 16;
      const vh = video.videoHeight || 9;
      this.mesh.scale.set(w, (w * vh) / vw, 1);
      this.mesh.visible = true;
    };

    video.addEventListener("loadedmetadata", resize);
    video.addEventListener("loadeddata", resize);
  },

  // ВАЖНО: методы нельзя называть play/pause — A-Frame вызывает их
  // у компонентов при старте сцены, и видео включалось бы само.
  startVideo() {
    if (!this.video) return;
    // видео грузится только здесь — при первом появлении маркера
    if (this.video.readyState === 0) this.video.load();
    const p = this.video.play();
    if (p && p.catch) p.catch(() => {});
  },

  stopVideo() {
    if (this.video) this.video.pause();
  },

  remove() {
    if (this.video) {
      this.video.pause();
      this.video.removeAttribute("src");
      this.video.load();
    }
    if (this.mesh) this.mesh.material.map?.dispose();
  },
});

/* ---------- 4. Изображение на плоскости ---------- */

AFRAME.registerComponent("overlay-image", {
  schema: {
    src: { type: "string" },
    width: { type: "number", default: 0.8 },
    opacity: { type: "number", default: 1 },
  },

  init() {
    const material = new THREE.MeshBasicMaterial({
      transparent: true,
      opacity: this.data.opacity,
      depthWrite: false,
      toneMapped: false,
    });
    this.mesh = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), material);
    this.mesh.visible = false;
    this.el.object3D.add(this.mesh);

    const tex = new THREE.TextureLoader().load(this.data.src, (t) => {
      if ("colorSpace" in t) t.colorSpace = THREE.SRGBColorSpace;
      const w = this.data.width;
      const h = w * (t.image.height / t.image.width);
      this.mesh.scale.set(w, h, 1);
      this.mesh.visible = true;
    });
    material.map = tex;
    material.needsUpdate = true;
  },
});

/* ---------- 5. Текст (canvas-текстура, кириллица) ---------- */

/**
 * overlay-text="value: ...; subtitle: ...; width: 0.9; ..."
 * Штатный <a-text> в A-Frame не умеет кириллицу (bitmap-шрифт),
 * поэтому текст рисуется на canvas и натягивается на плоскость.
 */
AFRAME.registerComponent("overlay-text", {
  schema: {
    value: { type: "string" },
    subtitle: { type: "string", default: "" },
    width: { type: "number", default: 0.9 },
    color: { type: "color", default: "#ffffff" },
    subtitleColor: { type: "color", default: "#c7d0ea" },
    background: { type: "string", default: "rgba(8,10,24,0.78)" },
    align: { type: "string", default: "left" },
    fontScale: { type: "number", default: 1 },
  },

  init() {
    this._build();
  },

  update(oldData) {
    if (this.canvas) this._build();
  },

  _wrap(ctx, text, maxWidth) {
    const lines = [];
    text.split("\n").forEach((paragraph) => {
      const words = paragraph.split(" ");
      let line = "";
      words.forEach((word) => {
        const test = line ? `${line} ${word}` : word;
        if (ctx.measureText(test).width > maxWidth && line) {
          lines.push(line);
          line = word;
        } else {
          line = test;
        }
      });
      lines.push(line);
    });
    return lines;
  },

  _build() {
    const d = this.data;
    const W = 1024;
    const pad = 44;
    const titleSize = Math.round(66 * d.fontScale);
    const subSize = Math.round(38 * d.fontScale);

    const canvas = document.createElement("canvas");
    const ctx = canvas.getContext("2d");

    const titleFont = `700 ${titleSize}px "Segoe UI", Roboto, Arial, sans-serif`;
    const subFont = `400 ${subSize}px "Segoe UI", Roboto, Arial, sans-serif`;

    ctx.font = titleFont;
    const titleLines = this._wrap(ctx, d.value || "", W - pad * 2);

    ctx.font = subFont;
    const subLines = d.subtitle ? this._wrap(ctx, d.subtitle, W - pad * 2) : [];

    const titleLH = titleSize * 1.22;
    const subLH = subSize * 1.3;
    const H = Math.round(
      pad * 2 + titleLines.length * titleLH + (subLines.length ? subSize * 0.5 + subLines.length * subLH : 0)
    );

    canvas.width = W;
    canvas.height = H;

    if (d.background && d.background !== "none") {
      ctx.fillStyle = d.background;
      const r = 26;
      ctx.beginPath();
      if (ctx.roundRect) ctx.roundRect(0, 0, W, H, r);
      else ctx.rect(0, 0, W, H);
      ctx.fill();
    }

    ctx.textBaseline = "top";
    ctx.textAlign = d.align === "center" ? "center" : "left";
    const x = d.align === "center" ? W / 2 : pad;
    let y = pad;

    ctx.font = titleFont;
    ctx.fillStyle = d.color;
    titleLines.forEach((line) => {
      ctx.fillText(line, x, y);
      y += titleLH;
    });

    if (subLines.length) {
      y += subSize * 0.5;
      ctx.font = subFont;
      ctx.fillStyle = d.subtitleColor;
      subLines.forEach((line) => {
        ctx.fillText(line, x, y);
        y += subLH;
      });
    }

    const texture = canvasTexture(canvas);
    const material = new THREE.MeshBasicMaterial({
      map: texture,
      transparent: true,
      depthWrite: false,
      toneMapped: false,
    });

    const planeW = d.width;
    const planeH = (planeW * H) / W;

    if (!this.mesh) {
      this.mesh = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), material);
      this.el.object3D.add(this.mesh);
    } else {
      this.mesh.material.map?.dispose();
      this.mesh.material = material;
    }
    this.mesh.scale.set(planeW, planeH, 1);
    this.mesh.geometry.dispose();
    this.mesh.geometry = new THREE.PlaneGeometry(1, 1);

    this.height = planeH;
    this.canvas = canvas;
  },
});

/* ---------- 6. Разворот к камере ---------- */

/**
 * face-camera="mode: yaw" — плоскость всегда развёрнута к зрителю.
 * Полезно для подписей, которые не должны «лежать» на маркере.
 */
AFRAME.registerComponent("face-camera", {
  schema: { mode: { type: "string", default: "yaw" } },

  tick() {
    const cam = this.el.sceneEl?.camera;
    if (!cam) return;

    const camPos = new THREE.Vector3();
    cam.getWorldPosition(camPos);

    if (this.data.mode === "full") {
      const camQ = new THREE.Quaternion();
      cam.getWorldQuaternion(camQ);
      const parentQ = new THREE.Quaternion();
      this.el.object3D.parent.getWorldQuaternion(parentQ).invert();
      this.el.object3D.quaternion.copy(parentQ.multiply(camQ));
      return;
    }

    const local = this.el.object3D.parent.worldToLocal(camPos.clone());
    const p = this.el.object3D.position;
    this.el.object3D.rotation.set(0, Math.atan2(local.x - p.x, local.z - p.z), 0);
  },
});

/* ---------- 7. Живое покачивание модели ---------- */

AFRAME.registerComponent("gentle-bob", {
  schema: {
    amplitude: { type: "number", default: 0.006 },
    speed: { type: "number", default: 0.0011 },
    tilt: { type: "number", default: 4 },
  },

  init() {
    this._base = null;
    this.tick = (t) => {
      if (!this._base) this._base = this.el.object3D.position.clone();
      const phase = t * this.data.speed;
      this.el.object3D.position.y = this._base.y + Math.sin(phase) * this.data.amplitude;
      this.el.object3D.rotation.z = (Math.sin(phase * 2) * this.data.tilt * Math.PI) / 180;
    };
  },
});

/* ---------- 8. Звук ---------- */

/**
 * overlay-audio="src: url(...); volume: 0.6; loop: false"
 * Работает через Web Audio (THREE.Audio), поэтому требует
 * «разблокировки» звука жестом пользователя — это делает app.js
 * при нажатии на кнопку старта.
 */
AFRAME.registerComponent("overlay-audio", {
  schema: {
    src: { type: "string" },
    volume: { type: "number", default: 0.7 },
    loop: { type: "boolean", default: false },
  },

  init() {
    waitForScene(this.el)
      .then((sceneEl) => {
        let listener = sceneEl.audioListener;
        if (!listener) {
          listener = new THREE.AudioListener();
          sceneEl.audioListener = listener;
          if (sceneEl.camera) sceneEl.camera.add(listener);
        }
        this.sound = new THREE.Audio(listener);
        new THREE.AudioLoader().load(
          this.data.src,
          (buffer) => {
            this.sound.setBuffer(buffer);
            this.sound.setLoop(this.data.loop);
            this.sound.setVolume(this.data.volume);
            if (this._wantsPlay) this.startAudio();
          },
          undefined,
          (err) => console.warn("[ar] не загрузился звук", this.data.src, err)
        );
      })
      .catch(() => {});
  },

  // имена не play/pause: их вызывает сам A-Frame при старте сцены
  startAudio() {
    this._wantsPlay = true;
    if (!this.sound || !this.sound.buffer) return;
    if (this.sound.isPlaying) this.sound.stop();
    this.sound.play();
  },

  stopAudio() {
    this._wantsPlay = false;
    if (this.sound && this.sound.isPlaying) this.sound.pause();
  },
});

export { AFRAME, THREE, waitForScene };
