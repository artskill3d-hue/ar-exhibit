/* ============================================================
   Загрузка контента выставки.
   Сам контент лежит в js/content.json и редактируется
   в админке (/admin.html). Здесь — только значения по умолчанию
   и применение оформления.
   ============================================================ */

const DEFAULTS = {
  title: "Оживи экспонат",
  subtitle: "Наведите камеру на плакат рядом с экспонатом",
  hint: "Наведите камеру на плакат",
  accent: "#ffbe50",
  autoStart: true,
  imageTargetSrc: "assets/targets/targets.mind",
  dome: { enabled: false, useCamera: true, background: "#070a14", objects: [] },
  targets: [],
};

export async function loadContent() {
  const url = new URL("content.json", import.meta.url);
  const response = await fetch(url, { cache: "no-store" });
  if (!response.ok) throw new Error(`content.json: HTTP ${response.status}`);

  const data = await response.json();
  return {
    ...DEFAULTS,
    ...data,
    targets: Array.isArray(data.targets) ? data.targets : [],
  };
}

export function applyTheme(content) {
  if (content.accent) document.documentElement.style.setProperty("--accent", content.accent);
}
