/* ============================================================
   Логика AR-страницы: старт камеры, прогресс, трекинг, HUD.
   Контент — в js/content.json (редактируется в /admin.html).
   ============================================================ */

import { loadContent, applyTheme } from "./content.js?v=mx1ybzcn";
import { buildLayer, playLayer, pauseLayer } from "./overlays.js?v=mx1ybzcn";

const scene = document.getElementById("scene");

const ui = {
  start: document.getElementById("screen-start"),
  loading: document.getElementById("screen-loading"),
  error: document.getElementById("screen-error"),
  loadingText: document.getElementById("loading-text"),
  progressBar: document.getElementById("progress-bar"),
  errorText: document.getElementById("error-text"),
  hud: document.getElementById("hud"),
  hint: document.getElementById("hint"),
  toast: document.getElementById("toast"),
  startBtn: document.getElementById("start-btn"),
  retryBtn: document.getElementById("retry-btn"),
  fsBtn: document.getElementById("fs-btn"),
  resetBtn: document.getElementById("reset-btn"),
  iosHint: document.getElementById("ios-hint"),
  iosHintClose: document.getElementById("ios-hint-close"),
};

const state = {
  started: false,
  arReady: false,
  hintTimer: null,
  readyTimer: null,
  toastTimer: null,
  foundCount: 0,
  showHintTimer: null,
};

/* ---------- контент ---------- */

let CONTENT = {
  title: "Оживи экспонат",
  subtitle: "",
  hint: "",
  accent: "#ffbe50",
  imageTargetSrc: "",
  targets: [],
};

try {
  CONTENT = await loadContent();
  applyTheme(CONTENT);
} catch (error) {
  setTimeout(() => fail(error), 0);
}

/* ---------- тексты из контента ---------- */

function applyContent() {
  document.title = `${CONTENT.title} — AR-гид`;

  const h1 = ui.start.querySelector("h1");
  if (h1 && CONTENT.title) {
    const [first, ...rest] = CONTENT.title.split(" ");
    h1.innerHTML = rest.length ? `${first}<br><span>${rest.join(" ")}</span>` : first;
  }

  const sub = ui.start.querySelector(".sub");
  if (sub && CONTENT.subtitle) sub.textContent = CONTENT.subtitle;

  if (CONTENT.hint) ui.hint.lastChild.textContent = ` ${CONTENT.hint}`;
}

/* ---------- гироскоп: мостик при потере маркера ---------- */

const THREE = window.AFRAME.THREE;

const gyro = {
  q: null,          // ориентация камеры (в конвенции three.js)
  at: 0,            // когда пришло последнее событие
  listening: false,
  available: false,
};

// для диагностики на устройстве: window.__arGyro
window.__arGyro = gyro;

// переводим углы устройства в кватернион камеры так же,
// как это делает трёхмерный DeviceOrientationControls
const _zee = new THREE.Vector3(0, 0, 1);
const _euler = new THREE.Euler();
const _q0 = new THREE.Quaternion();
const _q1 = new THREE.Quaternion(-Math.SQRT1_2, 0, 0, Math.SQRT1_2); // -90° по X

function deviceQuaternion(alpha, beta, gamma, orient) {
  _euler.set(beta, alpha, -gamma, "YXZ");
  const q = new THREE.Quaternion().setFromEuler(_euler);
  q.multiply(_q1);
  q.multiply(_q0.setFromAxisAngle(_zee, -orient));
  return q;
}

function startGyro() {
  if (gyro.listening) return;
  gyro.listening = true;

  window.addEventListener(
    "deviceorientation",
    (event) => {
      if (event.alpha === null && event.beta === null && event.gamma === null) return;

      const angle = screen.orientation?.angle ?? window.orientation ?? 0;
      gyro.q = deviceQuaternion(
        THREE.MathUtils.degToRad(event.alpha || 0),
        THREE.MathUtils.degToRad(event.beta || 0),
        THREE.MathUtils.degToRad(event.gamma || 0),
        (angle * Math.PI) / 180
      );
      gyro.at = performance.now();
      gyro.available = true;
    },
    true
  );
}

async function enableGyro() {
  if (gyro.listening || CONTENT.gyroBridge !== true) return;

  const DOE = window.DeviceOrientationEvent;
  if (!DOE) return;

  // iOS спрашивает разрешение только по жесту
  if (typeof DOE.requestPermission === "function") {
    try {
      const state = await DOE.requestPermission();
      if (state !== "granted") return;
    } catch {
      return;
    }
  }

  startGyro();
}

/**
 * Мостик: пока маркер виден, запоминаем позу объекта и ориентацию телефона.
 * Когда маркер потерян — каждый кадр поворачиваем объект по гироскопу,
 * чтобы он остался на том же месте в комнате (а не прилип к экрану).
 * Через N мс — скрываем.
 *
 * Важно: MindAR после потери маркера перестаёт присылать обновления,
 * поэтому обновлять позу приходится своим requestAnimationFrame-циклом.
 */
const frozen = new Set();
let bridgeRAF = 0;
window.__arFrozen = frozen;

function bridgeTick() {
  const now = performance.now();
  const windowMs = Number(CONTENT.gyroBridgeMs) || 0;

  frozen.forEach((state) => {
    const fresh = gyro.q && now - gyro.at < 400;

    if (!fresh || !windowMs || now - state.lostAt > windowMs) {
      frozen.delete(state);
      window.__bridgeEnd = { now: Math.round(now), lostAt: Math.round(state.lostAt), windowMs, held: Math.round(now - state.lostAt) };
      state.original(null); // вернуть «невидимость» — сработает targetLost
      return;
    }

    // поворот камеры с момента потери: R = Q_new^-1 * Q_old
    const rotation = gyro.q.clone().invert().multiply(state.qLost);
    const bridged = new THREE.Matrix4().makeRotationFromQuaternion(rotation);
    bridged.multiply(new THREE.Matrix4().fromArray(state.last));
    state.original(bridged.elements);
  });

  bridgeRAF = frozen.size ? requestAnimationFrame(bridgeTick) : 0;
}

function attachBridge(anchor) {
  if (CONTENT.gyroBridge !== true || CONTENT.sticky === true) return;

  const setup = () => {
    const comp = anchor.components["mindar-image-target"];
    if (!comp || comp.__bridgeAttached) return;

    const original = comp.updateWorldMatrix.bind(comp);
    const state = {
      original,
      last: null,
      qLost: null,
      lostAt: 0,
    };

    comp.updateWorldMatrix = (matrix) => {
      if (matrix) {
        state.last = new Float32Array(matrix);
        state.qLost = gyro.q ? gyro.q.clone() : null;
        state.lostAt = 0;
        frozen.delete(state);
        return original(matrix);
      }

      const windowMs = Number(CONTENT.gyroBridgeMs) || 0;
      if (!state.last || !windowMs) return original(matrix);

      state.lostAt = performance.now();
      frozen.add(state);
      if (!bridgeRAF) bridgeRAF = requestAnimationFrame(bridgeTick);

      // MindAR умножает переданную матрицу на месте, поэтому отдаём копию
      return original(new Float32Array(state.last));
    };

    comp.__bridgeAttached = true;
  };

  setup();
  if (!anchor.hasLoaded) anchor.addEventListener("loaded", setup, { once: true });
}

/* ---------- закрепление контента ---------- */

/**
 * «Липкий» режим: пока маркер виден — контент привязан к плакату.
 * Когда маркер потерян — MindAR пытается спрятать объект (передаёт null),
 * мы вместо этого подставляем последнюю известную матрицу, и контент
 * остаётся на экране и продолжает анимироваться.
 */
function attachSticky(anchor) {
  if (CONTENT.sticky !== true) return;

  const setup = () => {
    const comp = anchor.components["mindar-image-target"];
    if (!comp || comp.__stickyAttached) return;

    const original = comp.updateWorldMatrix.bind(comp);
    let last = null;
    let lostAt = 0;

    comp.updateWorldMatrix = (matrix) => {
      if (matrix) {
        last = new Float32Array(matrix);
        lostAt = 0;
        return original(matrix);
      }

      if (!last) return original(matrix);

      const timeout = Number(CONTENT.stickyTimeout) || 0;
      if (timeout > 0) {
        if (!lostAt) lostAt = performance.now();
        if (performance.now() - lostAt > timeout * 1000) {
          last = null;
          return original(matrix);
        }
      }

      return original(last);
    };

    comp.__stickyAttached = true;
    comp.__sticky = {
      reset() {
        last = null;
        lostAt = 0;
        original(null);
      },
    };
  };

  setup();
  if (!anchor.hasLoaded) anchor.addEventListener("loaded", setup, { once: true });
}

function resetSticky() {
  scene.querySelectorAll("[data-target-id]").forEach((anchor) => {
    (anchor._layers || []).forEach(pauseLayer);
    anchor.components["mindar-image-target"]?.__sticky?.reset();
  });

  state.foundCount = 0;
  ui.resetBtn.classList.add("hidden");
  ui.hint.classList.remove("hidden");
}

/* ---------- сборка целей ---------- */

function buildTargets() {
  CONTENT.targets.forEach((target) => {
    if (!Array.isArray(target.layers)) return;

    const anchor = document.createElement("a-entity");
    anchor.setAttribute("mindar-image-target", `targetIndex: ${target.targetIndex}`);
    anchor.dataset.targetId = target.id;

    // Слои создаём сразу: так модели и видео успевают загрузиться,
    // и первый показ происходит без задержки.
    const layers = target.layers.map((layer) => {
      const el = buildLayer(layer);
      anchor.appendChild(el);
      return el;
    });

    anchor.addEventListener("targetFound", () => {
      state.foundCount += 1;
      clearTimeout(state.showHintTimer);
      layers.forEach(playLayer);
      showToast(target.toast || target.name || "");
      ui.hint.classList.add("hidden");
      clearTimeout(state.hintTimer);
      if (CONTENT.sticky === true) ui.resetBtn.classList.remove("hidden");
    });

    anchor.addEventListener("targetLost", () => {
      state.foundCount = Math.max(0, state.foundCount - 1);
      layers.forEach(pauseLayer);
      if (state.foundCount === 0) {
        clearTimeout(state.showHintTimer);
        state.showHintTimer = setTimeout(() => {
          if (state.foundCount === 0) ui.hint.classList.remove("hidden");
        }, 900);
      }
    });

    scene.appendChild(anchor);

    anchor._layers = layers;
    attachBridge(anchor);
    attachSticky(anchor);
  });
}

/* ---------- экраны ---------- */

function showScreen(name) {
  ui.start.classList.toggle("hidden", name !== "start");
  ui.loading.classList.toggle("hidden", name !== "loading");
  ui.error.classList.toggle("hidden", name !== "error");
}

function setProgress(value) {
  ui.progressBar.style.width = `${Math.round(Math.min(1, Math.max(0, value)) * 100)}%`;
}

function fail(error) {
  clearTimeout(state.readyTimer);
  state.started = false;

  const reason = String(error?.message || error?.name || error || "");
  const map = [
    [/CAMERA_TIMEOUT/i, "Браузер не ответил на запрос камеры. Проверьте, не осталось ли незакрытым окно разрешения, и нажмите «Попробовать снова»."],
    [/NotAllowedError|Permission|denied/i, "Доступ к камере запрещён. Разрешите его в настройках браузера для этого сайта и обновите страницу."],
    [/NotFoundError|DevicesNotFound/i, "Камера не найдена. Проверьте, что она не закрыта чехлом и не занята другим приложением."],
    [/NotReadableError|TrackStart/i, "Камера занята другим приложением. Закройте его и попробуйте снова."],
    [/OverconstrainedError/i, "Камера не поддерживает нужный режим съёмки."],
    [/VIDEO_FAIL/i, "Браузер не дал доступ к камере. Разрешите доступ в настройках сайта."],
    [/insecure|https/i, "Страница открыта по http. Камера работает только по https (или на localhost)."],
    [/targets\.mind|HTTP 4|fetch/i, "Не загрузился файл маркеров (targets.mind). Проверьте интернет и путь в js/content.js."],
  ];
  const message = map.find(([re]) => re.test(reason))?.[1]
    || "Не удалось запустить AR. Попробуйте обновить страницу или открыть её в Safari / Chrome.";

  console.error("[ar] ошибка запуска:", error);
  ui.errorText.textContent = message;
  showScreen("error");
}

/* ---------- тост ---------- */

function showToast(text) {
  if (!text) return;
  ui.toast.textContent = text;
  ui.toast.classList.remove("hidden");
  requestAnimationFrame(() => ui.toast.classList.add("toast--show"));
  clearTimeout(state.toastTimer);
  state.toastTimer = setTimeout(() => {
    ui.toast.classList.remove("toast--show");
    setTimeout(() => ui.toast.classList.add("hidden"), 250);
  }, 2600);
}

/* ---------- загрузка маркеров с прогрессом ---------- */

async function preloadTargets(onProgress) {
  const response = await fetch(CONTENT.imageTargetSrc, { cache: "force-cache" });
  if (!response.ok) throw new Error(`HTTP ${response.status} для ${CONTENT.imageTargetSrc}`);

  const total = Number(response.headers.get("content-length")) || 0;
  if (!response.body || !total) {
    await response.arrayBuffer();
    onProgress(1);
    return;
  }

  const reader = response.body.getReader();
  let received = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    received += value.length;
    onProgress(received / total);
  }
}

/* ---------- камера ---------- */

async function ensureCamera() {
  if (!navigator.mediaDevices?.getUserMedia) {
    throw new Error("VIDEO_FAIL: браузер не поддерживает getUserMedia");
  }
  if (!window.isSecureContext) {
    throw new Error("insecure context: нужен https");
  }

  // Проверяем доступ сами, чтобы показать точную причину,
  // и сразу освобождаем камеру — MindAR запросит её заново.
  const stream = await Promise.race([
    navigator.mediaDevices.getUserMedia({
      audio: false,
      video: { facingMode: { ideal: "environment" } },
    }),
    new Promise((_, reject) =>
      setTimeout(() => reject(new Error("CAMERA_TIMEOUT: нет ответа на запрос камеры")), 15000)
    ),
  ]);
  stream.getTracks().forEach((track) => track.stop());
}

/* ---------- звук ---------- */

function unlockAudio() {
  try {
    const listener = scene.audioListener;
    if (listener?.context?.state === "suspended") listener.context.resume();
  } catch (e) {
    console.warn("[ar] не удалось разблокировать звук", e);
  }
}

/* ---------- запуск ---------- */

async function start(auto = false) {
  if (state.started) return;
  state.started = true;
  ui.start.classList.add("hidden");
  showScreen("loading");
  setProgress(0.04);
  ui.loadingText.textContent = "Загружаем маркеры…";

  try {
    // камеру запрашиваем сразу и параллельно качаем маркеры:
    // разрешение и прогрев камеры не ждут файл на 1,3 МБ
    ui.loadingText.textContent = "Запрашиваем камеру…";
    setProgress(0.1);

    const camera = ensureCamera();
    const targets = preloadTargets((p) => setProgress(0.1 + p * 0.6));

    await Promise.all([camera, targets]);

    unlockAudio();

    ui.loadingText.textContent = "Включаем камеру…";
    setProgress(0.78);

    const system = scene.systems["mindar-image-system"];
    if (!system) throw new Error("mindar-image-system не найден");

    await system.start();
    state.readyTimer = setTimeout(() => {
      if (!state.arReady) fail(new Error("AR не запустился за 20 секунд"));
    }, 20000);
  } catch (error) {
    const reason = String(error?.name || "") + " " + String(error?.message || "");
    // Автозапуск мог не сработать, потому что браузеру нужен жест.
    // В этом случае показываем экран с кнопкой, а не ошибку.
    if (auto && /NotAllowed|Permission/i.test(reason)) {
      state.started = false;
      showScreen("start");
      ui.startBtn.disabled = false;
      return;
    }
    fail(error);
  }
}

/* ---------- полный экран ---------- */

const isStandalone =
  window.matchMedia("(display-mode: standalone)").matches || window.navigator.standalone === true;

const isIOS =
  /iPad|iPhone|iPod/.test(navigator.userAgent) ||
  (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);

function fullscreenAvailable() {
  return !isStandalone && Boolean(document.documentElement.requestFullscreen || document.documentElement.webkitRequestFullscreen);
}

function enterFullscreen() {
  const el = document.documentElement;
  const call = el.requestFullscreen || el.webkitRequestFullscreen;
  if (!call) return;
  try {
    const result = call.call(el, { navigationUI: "hide" });
    if (result && typeof result.catch === "function") result.catch(() => {});
  } catch {
    return;
  }
  if (screen.orientation?.lock) screen.orientation.lock("portrait").catch(() => {});
}

function updateFullscreenButton() {
  const active = Boolean(document.fullscreenElement || document.webkitFullscreenElement);
  ui.fsBtn.classList.toggle("hidden", !fullscreenAvailable() || active);
}

function setupFullscreen() {
  if (!fullscreenAvailable()) return;

  ui.fsBtn.addEventListener("click", enterFullscreen);
  document.addEventListener("fullscreenchange", updateFullscreenButton);
  document.addEventListener("webkitfullscreenchange", updateFullscreenButton);
  updateFullscreenButton();

  // первый тап по странице — самый надёжный способ получить полный экран
  document.addEventListener(
    "pointerdown",
    () => {
      unlockAudio();
      enableGyro();
      if (!document.fullscreenElement && !document.webkitFullscreenElement) enterFullscreen();
    },
    { once: true }
  );

  // и пробуем сразу: в некоторых браузерах это разрешено без жеста
  setTimeout(() => {
    if (!document.fullscreenElement) enterFullscreen();
  }, 400);
}

function maybeShowIosHint() {
  if (!isIOS || isStandalone) return;
  if (localStorage.getItem("ar-ios-hint") === "1") return;

  ui.iosHint.classList.remove("hidden");
  ui.iosHintClose.addEventListener("click", () => {
    ui.iosHint.classList.add("hidden");
    localStorage.setItem("ar-ios-hint", "1");
  });
}

/* ---------- события сцены ---------- */

scene.addEventListener("arReady", () => {
  state.arReady = true;
  state.arReadyMs = Math.round(performance.now());
  window.__arReadyMs = state.arReadyMs;
  clearTimeout(state.readyTimer);

  setProgress(1);
  ui.start.classList.add("hidden");
  ui.loading.classList.add("hidden");
  ui.error.classList.add("hidden");
  ui.hud.classList.remove("hidden");

  updateFullscreenButton();
  maybeShowIosHint();

  // если плакат не нашли за 15 секунд — подсказываем, что делать
  clearTimeout(state.hintTimer);
  state.hintTimer = setTimeout(() => {
    if (state.foundCount === 0) {
      ui.hint.lastChild.textContent = " Держите плакат целиком в кадре, без бликов";
    }
  }, 15000);
});

scene.addEventListener("arError", (event) => fail(event.detail?.error || new Error("VIDEO_FAIL")));

document.addEventListener("visibilitychange", () => {
  if (!state.arReady) return;
  const system = scene.systems["mindar-image-system"];
  if (!system) return;
  if (document.hidden) system.pause?.();
  else system.unpause?.();
});

/* ---------- кнопки ---------- */

ui.startBtn.addEventListener("click", () => {
  enableGyro();
  start(false);
});
ui.retryBtn.addEventListener("click", () => location.reload());
ui.resetBtn.addEventListener("click", resetSticky);

/* ---------- инициализация ---------- */

applyContent();
buildTargets();

// кнопка активна только когда контент загружен и цели собраны,
// иначе на медленной сети нажатие уходит «в пустоту»
ui.startBtn.disabled = false;

setupFullscreen();

// на Android и десктопе датчики доступны без жеста; на iOS ждём нажатия
if (typeof window.DeviceOrientationEvent !== "undefined" && typeof window.DeviceOrientationEvent.requestPermission !== "function") {
  enableGyro();
}

// камера запускается сама, если в контенте не выключен автозапуск
// ?manual=1 — принудительно показать стартовый экран (отладка)
const forceManual = new URLSearchParams(location.search).has("manual");
if (CONTENT.autoStart !== false && !forceManual) start(true);
