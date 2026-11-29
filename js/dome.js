/* ============================================================
   3DoF-купол: сцена «вокруг зрителя».
   Объекты висят по направлениям (азимут/высота/расстояние),
   камера управляется гироскопом — уход от плаката больше не важен.
   ============================================================ */

import "./components.js?v=mx20wqmd";
import { buildLayer, playLayer, pauseLayer } from "./overlays.js?v=mx20wqmd";

const AFRAME = window.AFRAME;
const THREE = AFRAME.THREE;

export function createDome({ scene, cameraEl, getOrientation }) {
  let group = null;
  let sky = null;
  let raf = 0;
  let active = false;
  let built = false;
  let q0 = null;
  let dragLook = false;
  let videoEl = null;
  let stream = null;

  async function startCameraBackground() {
    try {
      stream = await navigator.mediaDevices.getUserMedia({
        audio: false,
        video: { facingMode: { ideal: "environment" } },
      });

      videoEl = document.createElement("video");
      videoEl.className = "dome-video";
      videoEl.muted = true;
      videoEl.setAttribute("muted", "");
      videoEl.setAttribute("playsinline", "");
      videoEl.setAttribute("webkit-playsinline", "");
      videoEl.playsInline = true;
      videoEl.srcObject = stream;
      document.body.appendChild(videoEl);

      const playing = videoEl.play();
      if (playing && playing.catch) playing.catch(() => {});
    } catch (error) {
      console.warn("[dome] камера для фона недоступна", error);
      stopCameraBackground();
    }
  }

  function stopCameraBackground() {
    if (videoEl) {
      videoEl.pause();
      videoEl.srcObject = null;
      videoEl.remove();
      videoEl = null;
    }
    if (stream) {
      stream.getTracks().forEach((track) => track.stop());
      stream = null;
    }
  }

  function positionOnSphere(azimuth = 0, elevation = 0, distance = 2.5) {
    const az = THREE.MathUtils.degToRad(azimuth);
    const el = THREE.MathUtils.degToRad(elevation);
    return new THREE.Vector3(
      distance * Math.cos(el) * Math.sin(az),
      distance * Math.sin(el),
      -distance * Math.cos(el) * Math.cos(az)
    );
  }

  function place(el, object) {
    const azimuth = Number(object.azimuth) || 0;
    const elevation = Number(object.elevation) || 0;
    const distance = Number(object.distance) || 2.5;

    const point = positionOnSphere(azimuth, elevation, distance);
    el.setAttribute("position", `${point.x} ${point.y} ${point.z}`);

    // разворачиваем к центру: +Z плоскости должен смотреть на зрителя.
    // (lookAt ненадёжен — позиция может не успеть примениться)
    el.setAttribute("rotation", `${elevation} ${-azimuth} 0`);
  }

  function build(dome) {
    if (!dome.useCamera) {
      sky = document.createElement("a-sky");
      sky.setAttribute("geometry", "primitive: sphere; radius: 150; segmentsWidth: 48; segmentsHeight: 24");
      if (dome.panorama) {
        sky.setAttribute("src", dome.panorama);
      } else {
        sky.setAttribute("color", dome.background || "#070a14");
        sky.setAttribute("material", `color: ${dome.background || "#070a14"}; side: back; shader: flat`);
      }
      scene.appendChild(sky);
    }

    group = document.createElement("a-entity");
    group.id = "dome";
    scene.appendChild(group);

    // свет, чтобы модели читались и на фоне камеры
    const ambient = document.createElement("a-entity");
    ambient.setAttribute("light", "type: ambient; intensity: 1.1");
    group.appendChild(ambient);

    const sun = document.createElement("a-entity");
    sun.setAttribute("light", "type: directional; intensity: 1.2; color: #ffffff");
    sun.setAttribute("position", "0.6 1.2 0.8");
    group.appendChild(sun);

    const objects = Array.isArray(dome.objects) ? dome.objects : [];

    objects.forEach((object) => {
      const el = buildLayer({ ...object, position: [0, 0, 0] });
      group.appendChild(el);
      place(el, object);
    });

    built = true;
  }

  function loop() {
    if (!active) return;

    const orientation = getOrientation();
    if (orientation && q0) {
      // при входе «вперёд» = куда смотрел зритель в момент старта
      cameraEl.object3D.quaternion.copy(q0.clone().invert().multiply(orientation));
    }

    raf = requestAnimationFrame(loop);
  }

  async function enter(dome) {
    if (active || !dome || dome.enabled === false) return;

    if (!built) build(dome);

    // MindAR оставляет «AR-камеру» с near=10 и fov=45 — для купола это
    // отсекает всё ближе 10 м, поэтому возвращаем нормальные параметры
    const camera = cameraEl.components?.camera?.camera;
    if (camera) {
      camera.near = 0.05;
      camera.far = 300;
      camera.fov = 70;
      camera.updateProjectionMatrix();
    }

    if (dome.useCamera) await startCameraBackground();

    group.object3D.visible = true;
    if (sky) sky.object3D.visible = true;
    active = true;

    // видео и анимации внутри купола должны играть сразу.
    // Компоненты создаются асинхронно, поэтому пробуем дважды.
    const startMedia = () => group.querySelectorAll("[data-layer-type]").forEach((el) => playLayer(el));
    startMedia();
    setTimeout(startMedia, 300);

    // страховка от белого фона страницы
    document.documentElement.style.background = dome.useCamera ? "#000" : dome.background || "#070a14";

    q0 = getOrientation()?.clone() || null;

    if (q0) {
      loop();
    } else {
      // нет датчиков — даём осмотреться мышью/пальцем
      dragLook = true;
      cameraEl.setAttribute("look-controls", "enabled: true");
    }
  }

  function exit() {
    if (!active) return;

    active = false;
    cancelAnimationFrame(raf);
    raf = 0;

    if (group) group.object3D.visible = false;
    if (sky) sky.object3D.visible = false;

    stopCameraBackground();

    if (group) group.querySelectorAll("[data-layer-type]").forEach((el) => pauseLayer(el));

    document.documentElement.style.background = "";
    cameraEl.object3D.quaternion.set(0, 0, 0, 1);

    if (dragLook) {
      dragLook = false;
      cameraEl.setAttribute("look-controls", "enabled: false");
    }
  }

  return {
    enter,
    exit,
    get active() {
      return active;
    },
  };
}
