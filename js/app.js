/* ============================================================
   Логика AR-страницы: старт камеры, прогресс, трекинг, HUD.
   Контент — в js/content.json (редактируется в /admin.html).
   ============================================================ */

import { loadContent, applyTheme } from "./content.js?v=mx22fdpw";
import { buildLayer, playLayer, pauseLayer } from "./overlays.js?v=mx22fdpw";
import { createDome } from "./dome.js?v=mx22fdpw";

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
  domeExit: document.getElementById("dome-exit"),
  gyroBtn: document.getElementById("gyro-btn"),
  motionPrompt: document.getElementById("motion-prompt"),
  motionAllow: document.getElementById("motion-allow"),
  motionSkip: document.getElementById("motion-skip"),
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
  listening: false, // слушатель навешен
  permitted: false, // разрешение на датчики получено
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
      // без разрешения iOS отдаёт события с пустыми полями — такие не считаем
      if (event.alpha === null || event.beta === null || event.gamma === null) return;
      if (event.alpha === undefined || event.beta === undefined || event.gamma === undefined) return;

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
  const DOE = window.DeviceOrientationEvent;
  if (!DOE) return false;

  // iOS спрашивает разрешение только по жесту и только один раз
  if (typeof DOE.requestPermission === "function" && !gyro.permitted) {
    try {
      const state = await DOE.requestPermission();
      if (state !== "granted") return false;
      gyro.permitted = true;
    } catch {
      return false;
    }
  }

  startGyro();

  try {
    localStorage.setItem("ar-motion-ok", "1");
  } catch {}

  return true;
}

/* ---------- 360°-купол ---------- */

const cameraEl = document.querySelector("a-camera");
const dome = createDome({ scene, cameraEl, getOrientation: () => gyro.q });

function askMotionPermission() {
  return new Promise((resolve) => {
    const allow = ui.motionAllow;
    const skip = ui.motionSkip;

    const finish = (ok) => {
      ui.motionPrompt.classList.add("hidden");
      allow.removeEventListener("click", onAllow);
      skip.removeEventListener("click", onSkip);
      resolve(ok);
    };

    const onAllow = async () => finish(await enableGyro());
    const onSkip = () => finish(false);

    allow.addEventListener("click", onAllow);
    skip.addEventListener("click", onSkip);
    ui.motionPrompt.classList.remove("hidden");
  });
}

function waitForOrientation(timeout = 800) {
  return new Promise((resolve) => {
    const started = performance.now();
    const tick = () => {
      if (gyro.q) resolve(true);
      else if (performance.now() - started > timeout) resolve(false);
      else setTimeout(tick, 50);
    };
    tick();
  });
}

async function enterDome() {
  if (!CONTENT.dome?.enabled || dome.active) return;

  let ok = false;

  if (isIOSLike) {
    // разрешение уже давали в этой сессии — окно не нужно
    ok = gyro.permitted ? await enableGyro() : await askMotionPermission();
    if (ok) ok = await waitForOrientation(800);
  } else {
    ok = await enableGyro();
    if (ok) ok = await waitForOrientation(600);
  }

  enterDomeNow();

  // датчики не поднялись — даём кнопку, чтобы включить их на месте
  ui.gyroBtn.classList.toggle("hidden", Boolean(ok && gyro.q));
}

function enterDomeNow() {
  const system = scene.systems["mindar-image-system"];

  // pause(true): трекинг останавливается, но камера продолжает работать —
  // она и служит фоном купола (никакого второго запроса и чёрного экрана)
  try {
    system?.pause?.(true);
  } catch (error) {
    console.warn("[ar] не удалось приостановить трекинг", error);
  }

  // прячем AR-объекты, пока зритель в куполе
  scene.querySelectorAll("[data-target-id]").forEach((anchor) => {
    anchor.object3D.visible = false;
  });

  ui.hint.classList.add("hidden");
  ui.domeExit.classList.remove("hidden");

  // тост про экспонат больше не нужен
  ui.toast.classList.remove("toast--show");
  setTimeout(() => ui.toast.classList.add("hidden"), 250);

  dome.enter(CONTENT.dome);
}
function exitDome() {
  if (!dome.active) return;

  dome.exit();
  ui.domeExit.classList.add("hidden");
  ui.gyroBtn.classList.add("hidden");
  ui.hint.classList.remove("hidden");

  try {
    scene.systems["mindar-image-system"]?.unpause?.();
  } catch (error) {
    console.warn("[ar] трекинг не вернулся, перезагружаем", error);
    location.reload();
  }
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

      // после первого распознавания уходим в 360°-купол
      if (CONTENT.dome?.enabled && !state.domeShown) {
        state.domeShown = true;
        setTimeout(enterDome, 900);
      }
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

    anchor._layers = layers;
    scene.appendChild(anchor);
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

// ?ios=1 — проверить iOS-ветку на компьютере (отладка)
const isIOSLike = isIOS || new URLSearchParams(location.search).has("ios");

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
  if (dome.active) return; // в куполе камера должна продолжать работать
  const system = scene.systems["mindar-image-system"];
  if (!system) return;
  if (document.hidden) system.pause?.();
  else system.unpause?.();
});

/* ---------- кнопки ---------- */

ui.startBtn.addEventListener("click", () => start(false));
ui.retryBtn.addEventListener("click", () => location.reload());
ui.domeExit.addEventListener("click", exitDome);

ui.gyroBtn.addEventListener("click", async () => {
  const granted = await enableGyro();

  if (!granted) {
    ui.gyroBtn.textContent = "Разрешите в настройках Safari";
    setTimeout(() => {
      ui.gyroBtn.textContent = "Включить датчики";
    }, 4000);
    return;
  }

  const started = await waitForOrientation(800);
  if (started && dome.active) {
    dome.useOrientation();
    ui.gyroBtn.classList.add("hidden");
  }
});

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

// iOS: на старте спрашиваем только камеру. Датчики движения запрашиваются
// позже — при входе в купол, чтобы не показывать два системных окна подряд.
const forceManual = new URLSearchParams(location.search).has("manual");
if (CONTENT.autoStart !== false && !forceManual) start(true);
