// 電気室の地図で MCCB の場所を表示する。管理者は地図上で場所を登録できる。
// 地図は2種類あり、管理画面の設定で工場ごとに使い分ける。
// - svg: 同梱の簡略図(public/maps/*.svg、scripts/buildRoomMaps.py で生成)。盤・区切りをタップして登録する。
// - image: 管理画面から追加した画像・PDFの地図。盤をドラッグで囲み、盤名を入れて登録する。
import { useEffect, useMemo, useRef, useState } from "react";
import {
  CATEGORY_COLOR_PRESETS,
  getCategoryColorKey,
} from "../shared/categoryColorUtils";
import { formatMccbLocation } from "../shared/mccbViewUtils";

const FLOORS = ["1F", "2F", "2次トーチ", "LT-UT"];
const ROOM_FLOOR = { "2次トーチ電気室": "2次トーチ", "LT-UT電気室": "LT-UT" };
const ZOOM_STEPS = [1, 1.5, 2, 3];

const MAP_STYLE = `
.room-map>svg{width:100%;height:auto;display:block}
.room-map .panel-group{cursor:var(--panel-cursor,default)}
.room-map .is-target>.panel{fill:#fecaca;stroke:#dc2626;stroke-width:6;animation:room-map-blink 1s infinite}
.room-map .is-target>.section{stroke:#dc2626}
.room-map .section.is-target-section{fill:#f87171;animation:room-map-blink 1s infinite}
.room-map .is-picked>.panel{stroke:#2563eb;stroke-width:6}
.room-map .section.is-picked-section{fill:#bfdbfe}
.room-map .map-target{fill:rgba(248,113,113,.35);stroke:#dc2626;stroke-width:4;vector-effect:non-scaling-stroke;animation:room-map-blink 1s infinite}
.room-map .map-picked{fill:rgba(96,165,250,.3);stroke:#2563eb;stroke-width:3;vector-effect:non-scaling-stroke}
@keyframes room-map-blink{50%{opacity:.45}}
`;

const guessSvgFloor = (mccb) =>
  (FLOORS.includes(mccb.location?.floor) && mccb.location.floor) ||
  ROOM_FLOOR[mccb.room] ||
  (mccb.room?.startsWith("2階") ? "2F" : "1F");

const guessImageMap = (mccb, maps) =>
  (maps.find((m) => m.id === mccb.location?.mapId) ||
    maps.find((m) => m.room === mccb.room) ||
    maps[0])?.id;

// 盤(と区切り)に強調用クラスを付ける。
const markLocation = (root, location, panelClass, sectionClass) => {
  if (!location?.panelId || location.mapId) return;
  const panel = root.querySelector(`#${CSS.escape(location.panelId)}`);
  if (!panel) return;
  panel.classList.add(panelClass);
  const section = location.section
    ? panel.querySelector(`[data-section="${CSS.escape(location.section)}"]`)
    : null;
  section?.classList.add(sectionClass);
};

const MapRect = ({ rect, className }) => (
  <rect className={className} x={rect[0]} y={rect[1]} width={rect[2]} height={rect[3]} />
);

export default function RoomMapModal({
  mccb,
  isAdmin,
  onUpdate,
  onClose,
  categoryColors,
}) {
  const location = mccb.location;
  // 地図の種類と画像地図の一覧。読めなければ同梱の簡略図を使う。
  const [config, setConfig] = useState(null);
  const isImageMode = config?.mode === "image";
  const maps = useMemo(() => config?.maps || [], [config]);
  // null の間は MCCB の登録場所・電気室から自動で選ぶ
  const [selectedFloor, setSelectedFloor] = useState(null);
  const floor =
    selectedFloor ?? (isImageMode ? guessImageMap(mccb, maps) : guessSvgFloor(mccb));
  const imageMap = isImageMode ? maps.find((m) => m.id === floor) : null;

  // 読み込んだ階と一緒に持ち、階の切替直後は前の階の図を出さない
  const [loaded, setLoaded] = useState({ floor: null, svg: "", error: "" });
  const svg = !isImageMode && loaded.floor === floor ? loaded.svg : "";
  const loadError = !isImageMode && loaded.floor === floor ? loaded.error : "";
  // 同じオブジェクトを渡し続けないと、再描画のたびに SVG が入れ直されて強調表示が消える
  const svgHtml = useMemo(() => ({ __html: svg }), [svg]);
  const [loadedImageId, setLoadedImageId] = useState(null);
  const isMapReady = isImageMode ? loadedImageId === floor : Boolean(svg);

  const [zoomIndex, setZoomIndex] = useState(0);
  const [picked, setPicked] = useState(null);
  const [panelName, setPanelName] = useState(location?.mapId ? location.panelId : "");
  const dragStart = useRef(null);
  const mapRef = useRef(null);

  useEffect(() => {
    let alive = true;
    fetch("/api/room-maps")
      .then((res) => (res.ok ? res.json() : Promise.reject(new Error(res.status))))
      .then((result) => alive && setConfig(result))
      .catch(() => alive && setConfig({ mode: "svg", maps: [] }));
    return () => {
      alive = false;
    };
  }, []);

  useEffect(() => {
    if (!config || isImageMode || !floor) return undefined;
    let alive = true;
    fetch(`${import.meta.env.BASE_URL}maps/${encodeURIComponent(floor)}.svg`)
      .then((res) => {
        if (!res.ok) throw new Error(res.status);
        return res.text();
      })
      .then((text) => alive && setLoaded({ floor, svg: text, error: "" }))
      .catch(
        () =>
          alive &&
          setLoaded({ floor, svg: "", error: `${floor} の図を読み込めませんでした。` }),
      );
    return () => {
      alive = false;
    };
  }, [config, isImageMode, floor]);

  useEffect(() => {
    const onKeyDown = (e) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [onClose]);

  // 簡略図: 強調表示とストランド色(管理画面の区分色)を SVG に反映する。
  useEffect(() => {
    const root = mapRef.current;
    if (!root || !svg) return;
    ["is-target", "is-target-section", "is-picked", "is-picked-section"].forEach((cls) =>
      root.querySelectorAll(`.${cls}`).forEach((el) => el.classList.remove(cls)),
    );
    if (location?.floor === floor) {
      markLocation(root, location, "is-target", "is-target-section");
    }
    if (picked?.floor === floor) {
      markLocation(root, picked, "is-picked", "is-picked-section");
    }
    root.querySelectorAll("[data-category]").forEach((el) => {
      const preset = CATEGORY_COLOR_PRESETS[getCategoryColorKey(el.dataset.category, categoryColors)];
      if (el.tagName === "text") {
        el.setAttribute("fill", preset.textHex);
      } else {
        // 白は薄い帯だと見えないため、背景帯だけ灰色にする
        const isBand = el.classList.contains("strand-band");
        el.setAttribute("fill", isBand && preset.hex === "#ffffff" ? "#e5e7eb" : preset.hex);
      }
    });
  }, [svg, floor, location, picked, categoryColors]);

  // 図を開いた時・階を切り替えた時・拡大縮小した時に、対象の盤までスクロールする。
  useEffect(() => {
    if (!isMapReady) return;
    mapRef.current
      ?.querySelector(".is-target-section, .is-target")
      ?.scrollIntoView({ block: "center", inline: "center" });
  }, [isMapReady, floor, location, zoomIndex]);

  const handleMapClick = (e) => {
    if (!isAdmin || isImageMode) return;
    const panel = e.target.closest(".panel-group");
    if (!panel) return;
    const section = e.target.closest("[data-section]")?.dataset.section || "";
    setPicked({ floor, panelId: panel.id, section });
  };

  // 画像地図: ドラッグで囲んだ範囲を、画像のピクセル座標で持つ
  const toImagePoint = (e) => {
    const box = e.currentTarget.getBoundingClientRect();
    return [
      ((e.clientX - box.left) / box.width) * imageMap.width,
      ((e.clientY - box.top) / box.height) * imageMap.height,
    ];
  };

  const handlePointerDown = (e) => {
    if (!isAdmin) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    dragStart.current = toImagePoint(e);
  };

  const handlePointerMove = (e) => {
    if (!dragStart.current) return;
    const [x0, y0] = dragStart.current;
    const [x1, y1] = toImagePoint(e);
    const rect = [Math.min(x0, x1), Math.min(y0, y1), Math.abs(x1 - x0), Math.abs(y1 - y0)].map(
      Math.round,
    );
    setPicked({ floor: imageMap.name, mapId: imageMap.id, rect });
  };

  const handlePointerUp = () => {
    dragStart.current = null;
    // タップだけ(ほぼ動かしていない)は選択解除として扱う
    const minSize = imageMap.width * 0.005;
    if (picked?.rect && (picked.rect[2] < minSize || picked.rect[3] < minSize)) setPicked(null);
  };

  const handleSave = (nextLocation) => {
    onUpdate(mccb.id, { location: nextLocation });
    setPicked(null);
  };

  const floorTabs = isImageMode
    ? maps.map((m) => ({ id: m.id, label: m.name }))
    : FLOORS.map((f) => ({ id: f, label: f }));
  const zoom = ZOOM_STEPS[zoomIndex];
  const registeredText = formatMccbLocation(location);
  const imagePicked = picked && { ...picked, panelId: panelName.trim(), section: "" };

  return (
    <div
      onClick={onClose}
      className="fixed inset-0 bg-black/60 flex items-center justify-center z-50 p-2 sm:p-4 print:hidden"
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label={`${mccb.name} の場所`}
        onClick={(e) => e.stopPropagation()}
        className="bg-white rounded-2xl border border-gray-200 w-full max-w-4xl overflow-hidden flex flex-col h-[92vh]"
      >
        <div className="bg-gray-50 border-b p-3 flex flex-wrap items-center justify-between gap-2 shrink-0">
          <div className="min-w-0">
            <p className="text-xs text-gray-500">📍 場所</p>
            <h2 className="text-base font-black text-gray-800 break-words">{mccb.name}</h2>
            <p className="text-xs font-bold text-red-700">
              {registeredText || "場所が未登録です"}
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded-xl border border-gray-300 bg-white px-4 py-2 font-bold text-gray-700 hover:bg-gray-100"
          >
            操作画面に戻る
          </button>
        </div>

        <div className="border-b p-2 flex flex-wrap items-center gap-2 shrink-0 text-sm">
          {floorTabs.map((tab) => (
            <button
              key={tab.id}
              type="button"
              aria-pressed={floor === tab.id}
              onClick={() => setSelectedFloor(tab.id)}
              className={`rounded-lg px-4 py-1.5 font-bold border ${
                floor === tab.id
                  ? "bg-blue-600 text-white border-blue-600"
                  : "bg-white text-gray-700 border-gray-300 hover:bg-gray-100"
              }`}
            >
              {tab.label}
            </button>
          ))}
          <div className="ml-auto flex items-center gap-1">
            <button
              type="button"
              aria-label="縮小"
              disabled={zoomIndex === 0}
              onClick={() => setZoomIndex((i) => i - 1)}
              className="w-9 h-9 rounded-lg border border-gray-300 font-black disabled:opacity-40"
            >
              −
            </button>
            <span className="w-12 text-center text-xs text-gray-600">
              {Math.round(zoom * 100)}%
            </span>
            <button
              type="button"
              aria-label="拡大"
              disabled={zoomIndex === ZOOM_STEPS.length - 1}
              onClick={() => setZoomIndex((i) => i + 1)}
              className="w-9 h-9 rounded-lg border border-gray-300 font-black disabled:opacity-40"
            >
              ＋
            </button>
          </div>
        </div>

        <div className="flex-1 overflow-auto bg-slate-100">
          <style>{MAP_STYLE}</style>
          {isImageMode && !imageMap ? (
            <p className="p-6 text-center text-gray-600 font-bold">
              地図がまだ登録されていません。管理画面の「電気室マップ」から追加してください。
            </p>
          ) : loadError ? (
            <p className="p-6 text-center text-red-600 font-bold">{loadError}</p>
          ) : imageMap ? (
            <div
              ref={mapRef}
              className="room-map mx-auto relative"
              style={{ width: `${zoom * 100}%`, maxWidth: `${zoom * 880}px` }}
            >
              <img
                src={`/api/room-maps/${encodeURIComponent(imageMap.id)}/image`}
                alt={imageMap.name}
                draggable={false}
                onLoad={() => setLoadedImageId(imageMap.id)}
                className="block w-full h-auto select-none"
              />
              <svg
                viewBox={`0 0 ${imageMap.width} ${imageMap.height}`}
                preserveAspectRatio="none"
                onPointerDown={handlePointerDown}
                onPointerMove={handlePointerMove}
                onPointerUp={handlePointerUp}
                className="absolute inset-0 w-full h-full"
                // 管理者は指でなぞって囲むため、地図上のスクロール操作を止める
                style={{
                  height: "100%",
                  touchAction: isAdmin ? "none" : "auto",
                  cursor: isAdmin ? "crosshair" : "default",
                }}
              >
                {location?.mapId === imageMap.id && location.rect && (
                  <MapRect rect={location.rect} className="map-target is-target" />
                )}
                {picked?.mapId === imageMap.id && (
                  <MapRect rect={picked.rect} className="map-picked" />
                )}
              </svg>
            </div>
          ) : (
            <div
              ref={mapRef}
              onClick={handleMapClick}
              className="room-map mx-auto"
              style={{
                width: `${zoom * 100}%`,
                maxWidth: `${zoom * 720}px`,
                "--panel-cursor": isAdmin ? "pointer" : "default",
              }}
              // 自前で生成した public/maps の SVG のみを読み込む
              dangerouslySetInnerHTML={svgHtml}
            />
          )}
        </div>

        {isAdmin && (!isImageMode || imageMap) && (
          <div className="border-t bg-amber-50 p-3 flex flex-wrap items-center gap-2 shrink-0 text-sm">
            <span className="font-bold text-amber-900">
              🔧 場所の登録:
              {isImageMode
                ? picked
                  ? " 盤名を入れて登録"
                  : " 図の盤をドラッグで囲んで選択"
                : picked
                  ? ` ${formatMccbLocation(picked)}`
                  : " 図の盤(区切り)をタップして選択"}
            </span>
            {isImageMode && (
              <input
                value={panelName}
                onChange={(e) => setPanelName(e.target.value)}
                placeholder="盤名 (例: 1LC03 B)"
                aria-label="盤名"
                maxLength={60}
                className="border border-amber-300 rounded-lg px-2 py-1.5 bg-white w-44"
              />
            )}
            <div className="ml-auto flex gap-2">
              {location?.panelId && (
                <button
                  type="button"
                  onClick={() => handleSave(null)}
                  className="rounded-lg border border-gray-300 bg-white px-3 py-1.5 font-bold text-gray-700 hover:bg-gray-100"
                >
                  登録解除
                </button>
              )}
              <button
                type="button"
                disabled={!picked || (isImageMode && !panelName.trim())}
                onClick={() => handleSave(isImageMode ? imagePicked : picked)}
                className="rounded-lg bg-amber-600 px-3 py-1.5 font-bold text-white hover:bg-amber-700 disabled:opacity-40"
              >
                この位置に登録
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
