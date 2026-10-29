// 電気室マップの設定。地図の種類(同梱の簡略図 / 画像・PDF)の切替と、画像・PDFの地図の追加・変更・削除。
import { useEffect, useState } from "react";
import { UI_STYLES } from "./adminStyles";

const MODE_OPTIONS = [
  { mode: "svg", label: "簡略図", note: "この工場用に作り込んだ図。盤・区切りをタップして登録" },
  { mode: "image", label: "画像・PDF", note: "追加した図面に、盤をドラッグで囲んで登録" },
];
// PDF を画像にするときの長辺のピクセル数
const PDF_LONG_SIDE = 2400;

const readAsDataUrl = (blob) =>
  new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result);
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(blob);
  });

const readImageSize = (url) =>
  new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve({ width: img.naturalWidth, height: img.naturalHeight });
    img.onerror = () => reject(new Error("画像を読み込めませんでした。"));
    img.src = url;
  });

async function imageFileToPage(file) {
  const image = await readAsDataUrl(file);
  if (!/^data:image\/(png|jpeg|webp);/.test(image)) {
    throw new Error(`${file.name}: PNG・JPEG・WebP・PDF のいずれかを選んでください。`);
  }
  return { image, ...(await readImageSize(image)) };
}

// PDF は1ページずつ PNG にして、ページごとの地図にする
async function pdfFileToPages(file) {
  const pdfjs = await import("pdfjs-dist");
  pdfjs.GlobalWorkerOptions.workerSrc = new URL(
    "pdfjs-dist/build/pdf.worker.min.mjs",
    import.meta.url,
  ).href;
  const pdf = await pdfjs.getDocument({ data: await file.arrayBuffer() }).promise;
  const pages = [];
  for (let n = 1; n <= pdf.numPages; n += 1) {
    const page = await pdf.getPage(n);
    const base = page.getViewport({ scale: 1 });
    const viewport = page.getViewport({
      scale: PDF_LONG_SIDE / Math.max(base.width, base.height),
    });
    const canvas = document.createElement("canvas");
    canvas.width = Math.round(viewport.width);
    canvas.height = Math.round(viewport.height);
    const context = canvas.getContext("2d");
    context.fillStyle = "#fff";
    context.fillRect(0, 0, canvas.width, canvas.height);
    // 通常の描画は画面のコマ送りを待つため、タブが裏に回ると止まる。print は待たずに描く。
    await page.render({ canvas, canvasContext: context, viewport, intent: "print" }).promise;
    pages.push({ image: canvas.toDataURL("image/png"), width: canvas.width, height: canvas.height });
  }
  return pages;
}

export default function RoomMapSettingsPanel({ rooms = [] }) {
  const [config, setConfig] = useState(null);
  const [busyText, setBusyText] = useState("");
  const [uploadRoom, setUploadRoom] = useState("");

  useEffect(() => {
    fetch("/api/room-maps")
      .then((res) => (res.ok ? res.json() : Promise.reject(new Error(res.status))))
      .then(setConfig)
      .catch(() => setConfig({ mode: "svg", maps: [], error: true }));
  }, []);

  const send = async (url, method, body) => {
    const res = await fetch(url, {
      method,
      headers: { "Content-Type": "application/json" },
      body: body && JSON.stringify(body),
    });
    const result = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(result.error || `保存に失敗しました (${res.status})`);
    setConfig(result);
  };

  const run = async (text, task) => {
    setBusyText(text);
    try {
      await task();
    } catch (error) {
      alert(error.message);
    } finally {
      setBusyText("");
    }
  };

  const handleFiles = (e) => {
    const files = [...e.target.files];
    e.target.value = "";
    run("地図を読み込み中…", async () => {
      for (const file of files) {
        const baseName = file.name.replace(/\.[^.]+$/, "");
        const isPdf = file.type === "application/pdf" || /\.pdf$/i.test(file.name);
        const pages = isPdf ? await pdfFileToPages(file) : [await imageFileToPage(file)];
        for (const [i, page] of pages.entries()) {
          await send("/api/admin/room-maps", "POST", {
            ...page,
            name: pages.length > 1 ? `${baseName} ${i + 1}` : baseName,
            room: uploadRoom,
          });
        }
      }
    });
  };

  const updateMap = (map, changes) =>
    run("保存中…", () =>
      send(`/api/admin/room-maps/${encodeURIComponent(map.id)}`, "PATCH", { ...map, ...changes }),
    );

  const deleteMap = (map) => {
    if (!confirm(`地図「${map.name}」を削除しますか？\nこの地図に登録した場所は表示されなくなります。`)) return;
    run("削除中…", () => send(`/api/admin/room-maps/${encodeURIComponent(map.id)}`, "DELETE"));
  };

  if (!config) return <p className="text-xs text-gray-500">読み込み中…</p>;

  return (
    <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
      <div className={UI_STYLES.subsectionContainer}>
        <h3 className={UI_STYLES.labelSubsection}>地図の種類</h3>
        {config.error && (
          <p className="text-xs text-red-600">設定を読み込めませんでした。再読み込みしてください。</p>
        )}
        <div className="space-y-2">
          {MODE_OPTIONS.map((option) => (
            <label
              key={option.mode}
              className="flex items-start gap-2 text-sm bg-white border border-gray-200 rounded-lg p-2 cursor-pointer"
            >
              <input
                type="radio"
                name="room-map-mode"
                checked={config.mode === option.mode}
                disabled={Boolean(busyText) || config.error}
                onChange={() =>
                  run("保存中…", () =>
                    send("/api/admin/room-map-settings", "PUT", { mode: option.mode }),
                  )
                }
                className="mt-1"
              />
              <span>
                <span className="font-bold text-gray-800">{option.label}</span>
                <span className="block text-xs text-gray-500">{option.note}</span>
              </span>
            </label>
          ))}
        </div>
      </div>

      <div className={UI_STYLES.subsectionContainer}>
        <h3 className={UI_STYLES.labelSubsection}>
          画像・PDFの地図 ({config.maps.length})
        </h3>
        <div className="flex flex-wrap items-center gap-2">
          <select
            value={uploadRoom}
            onChange={(e) => setUploadRoom(e.target.value)}
            aria-label="追加する地図の電気室"
            className="border p-1.5 rounded text-xs bg-white"
          >
            <option value="">電気室(あとで選択)</option>
            {rooms.map((r) => (
              <option key={r} value={r}>
                {r}
              </option>
            ))}
          </select>
          <label
            className={`${UI_STYLES.btnPrimary} ${busyText ? "opacity-60 cursor-wait" : ""}`}
          >
            ＋ 画像・PDFを追加
            <input
              type="file"
              accept="image/png,image/jpeg,image/webp,application/pdf,.pdf"
              multiple
              disabled={Boolean(busyText)}
              onChange={handleFiles}
              className="hidden"
            />
          </label>
          {busyText && <span className="text-xs text-gray-500">{busyText}</span>}
        </div>
        <p className="text-xs text-gray-500">
          PDFはページごとに1枚の地図になります。地図の名前は場所の表示(例:「地図名 盤名」)に使われます。
        </p>
        <div className={UI_STYLES.listContainerTall}>
          {config.maps.length === 0 && (
            <p className="text-xs text-gray-400 p-1">まだ地図がありません。</p>
          )}
          {config.maps.map((map) => (
            <div key={map.id} className={`${UI_STYLES.listItem} gap-2`}>
              <a
                href={`/api/room-maps/${encodeURIComponent(map.id)}/image`}
                target="_blank"
                rel="noreferrer"
                className="shrink-0"
              >
                <img
                  src={`/api/room-maps/${encodeURIComponent(map.id)}/image`}
                  alt=""
                  className="h-10 w-14 object-contain bg-white border rounded"
                />
              </a>
              <input
                key={`${map.id}-${map.name}`}
                defaultValue={map.name}
                aria-label="地図の名前"
                onBlur={(e) => {
                  const name = e.target.value.trim();
                  if (!name) e.target.value = map.name;
                  else if (name !== map.name) updateMap(map, { name });
                }}
                className={UI_STYLES.inputSmall}
              />
              <select
                value={map.room}
                onChange={(e) => updateMap(map, { room: e.target.value })}
                aria-label={`${map.name} の電気室`}
                className="border p-1 rounded text-xs bg-white max-w-32"
              >
                <option value="">電気室なし</option>
                {rooms.map((r) => (
                  <option key={r} value={r}>
                    {r}
                  </option>
                ))}
              </select>
              <button
                type="button"
                onClick={() => deleteMap(map)}
                disabled={Boolean(busyText)}
                className={UI_STYLES.btnDangerSmall}
              >
                削除
              </button>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}
