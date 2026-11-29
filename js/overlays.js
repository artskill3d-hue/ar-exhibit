/* ============================================================
   Сборка AR-слоёв из простого описания (js/content.js).
   Один тип слоя = один компонент ниже.
   ============================================================ */

import "./components.js?v=mx1wud3y";

/**
 * @param {object} layer описание слоя из content.js
 * @returns {HTMLElement} <a-entity> с готовым оверлеем
 */
export function buildLayer(layer) {
  const el = document.createElement("a-entity");

  const [x, y, z] = layer.position || [0, 0, 0];
  el.setAttribute("position", `${x} ${y} ${z}`);

  if (layer.rotation) {
    const [rx, ry, rz] = layer.rotation;
    el.setAttribute("rotation", `${rx} ${ry} ${rz}`);
  }

  if (layer.billboard) {
    el.setAttribute("face-camera", `mode: ${layer.billboard === "full" ? "full" : "yaw"}`);
  }

  el.dataset.layerType = layer.type;

  switch (layer.type) {
    case "model": {
      const model = document.createElement("a-entity");
      model.setAttribute("gltf-model", `url(${layer.src})`);
      model.setAttribute(
        "fit-model",
        `size: ${layer.fit ?? 0.35}; bottom: ${layer.bottom ? "true" : "false"}`
      );
      if (layer.animation !== false) model.setAttribute("auto-animate", "");
      if (layer.bob) model.setAttribute("gentle-bob", "");
      el.appendChild(model);
      break;
    }

    case "video":
      el.setAttribute(
        "overlay-video",
        `src: ${layer.src}; width: ${layer.width ?? 0.8}; loop: ${layer.loop !== false}; muted: ${layer.muted !== false}; opacity: ${layer.opacity ?? 1}`
      );
      break;

    case "image":
      el.setAttribute("overlay-image", `src: ${layer.src}; width: ${layer.width ?? 0.8}; opacity: ${layer.opacity ?? 1}`);
      break;

    case "text":
      el.setAttribute(
        "overlay-text",
        [
          `value: ${layer.value ?? ""}`,
          `subtitle: ${layer.subtitle ?? ""}`,
          `width: ${layer.width ?? 0.9}`,
          `color: ${layer.color ?? "#ffffff"}`,
          `subtitleColor: ${layer.subtitleColor ?? "#c7d0ea"}`,
          `background: ${layer.background === undefined ? "rgba(8,10,24,0.78)" : layer.background}`,
          `align: ${layer.align ?? "left"}`,
          `fontScale: ${layer.fontScale ?? 1}`,
        ].join("; ")
      );
      break;

    case "audio":
      el.setAttribute("overlay-audio", `src: ${layer.src}; volume: ${layer.volume ?? 0.7}; loop: ${layer.loop === true}`);
      break;

    default:
      console.warn("[ar] неизвестный тип слоя:", layer.type);
  }

  return el;
}

function findComponent(el, name) {
  return el.components?.[name] || el.querySelector(`[${name}]`)?.components?.[name];
}

export function playLayer(el) {
  switch (el.dataset.layerType) {
    case "video":
      findComponent(el, "overlay-video")?.startVideo();
      break;
    case "audio":
      findComponent(el, "overlay-audio")?.startAudio();
      break;
    case "model":
      findComponent(el, "auto-animate")?.startAnimation();
      break;
  }
}

export function pauseLayer(el) {
  switch (el.dataset.layerType) {
    case "video":
      findComponent(el, "overlay-video")?.stopVideo();
      break;
    case "audio":
      findComponent(el, "overlay-audio")?.stopAudio();
      break;
    case "model":
      findComponent(el, "auto-animate")?.stopAnimation();
      break;
  }
}
